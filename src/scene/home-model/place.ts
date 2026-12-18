import { DEG } from '../../core/config/constants';
import type { Point } from '../../core/render-kit/geometry';
import {
    buildBsp, clipDetails, convexPieces, planeOf, planeSide,
    type BspNode, type ModelDetail, type ModelFace, type Plane, type Vec3,
} from './bsp';
import { modelExtent } from './framing';
import { assertConvex, assertFlat, type Detail, type Direction, type Extrusion, type HomeModel, type Material, type Rect, type Volume } from './format';

export interface Placement
{
    rotationDeg: number;
    eastM:       number;
    northM:      number;
}

//A material seen on a face with one orientation: all faces sharing both take the same colour on any frame.
export interface Paint
{
    material: Material;
    normal:   Vec3;
}

export interface PlacedHomeModel
{
    bsp:       BspNode | null;
    paints:    Paint[];
    footprint: Point[];
    height:    number;
    volumes:   Volume[];
    //The corners its outline on screen can touch, whatever the camera's pose.
    extent:    Vec3[];
}

interface RawFace
{
    points:      Vec3[];
    plane:       Plane;
    material:    string;
    doubleSided: boolean;
    details:     Detail[];
}

//Model x runs along the facade to the right and y away from the street, so the facade looks along -y.
export function modelToMap(model: Pick<HomeModel, 'frontAzimuth' | 'anchor'>, at: Placement): (x: number, y: number) => Point
{
    const azimuth = (model.frontAzimuth + at.rotationDeg) * DEG;
    const sin = Math.sin(azimuth);
    const cos = Math.cos(azimuth);
    return (x, y) =>
    {
        const dx = x - model.anchor[0];
        const dy = y - model.anchor[1];
        return [at.eastM - cos * dx - sin * dy, at.northM + sin * dx - cos * dy];
    };
}

function directionOf(n: Vec3): Direction
{
    const [ax, ay, az] = n.map(Math.abs);
    if (az >= ax && az >= ay)
    {
        return n[2] > 0 ? 'top' : 'bottom';
    }
    if (ax >= ay)
    {
        return n[0] > 0 ? 'right' : 'left';
    }
    return n[1] > 0 ? 'back' : 'front';
}

function extrusionRings(part: Extrusion): Vec3[][]
{
    const at: Record<Extrusion['plane'], (a: number, b: number, t: number) => Vec3> = {
        xy: (a, b, t) => [a, b, t],
        yz: (a, b, t) => [t, a, b],
        xz: (a, b, t) => [a, t, b],
    };
    const to3 = at[part.plane];
    const { outline, from, to } = part;
    const pieces = convexPieces(outline);
    const rings  = [
        ...pieces.map((ring) => ring.map(([a, b]) => to3(a, b, to))),
        ...pieces.map((ring) => ring.map(([a, b]) => to3(a, b, from)).reverse()),
        ...outline.map((p, i) =>
        {
            const q = outline[(i + 1) % outline.length];
            return [to3(p[0], p[1], from), to3(q[0], q[1], from), to3(q[0], q[1], to), to3(p[0], p[1], to)];
        }),
    ];
    //x, z and y in that order make a left-handed frame, which turns every ring inside out.
    return part.plane === 'xz' ? rings.map((ring) => [...ring].reverse()) : rings;
}

function rawFaces(model: HomeModel): RawFace[]
{
    return model.parts.flatMap((part, i) =>
    {
        if (part.shape === 'polygon')
        {
            const plane = planeOf(part.points);
            if (!plane)
            {
                return [];
            }
            assertFlat(part.points, (p) => planeSide(p, plane), `parts[${i}].points`);
            assertConvex(part.points, plane.n, `parts[${i}].points`);
            return [{ points: part.points, plane, material: part.material, doubleSided: part.doubleSided, details: part.details }];
        }
        return extrusionRings(part).flatMap((points) =>
        {
            const plane = planeOf(points);
            if (!plane)
            {
                return [];
            }
            const direction = directionOf(plane.n);
            const material  = part.faces[direction] === undefined ? part.material : part.faces[direction];
            return material === null ? [] : [{
                points, plane, material, doubleSided: false,
                details: part.details.filter((d) => d.on === direction),
            }];
        });
    });
}

const steps = (from: number, to: number, step: number): number[] =>
    Array.from({ length: Math.max(0, Math.ceil((to - from) / step - 1e-6)) }, (_, i) => from + i * step);

function detailRects(d: Detail): Rect[]
{
    if (d.kind === 'rects')
    {
        return d.rects;
    }
    if (d.kind === 'grid')
    {
        return [];
    }
    const [u0, v0, u1, v1] = d.area;
    return d.along === 'u'
        ? steps(v0, v1, d.step).map((v): Rect => [u0, v, u1, Math.min(v + d.width, v1)])
        : steps(u0, u1, d.step).map((u): Rect => [u, v0, Math.min(u + d.width, u1), v1]);
}

function detailLines(d: Detail): Rect[]
{
    if (d.kind !== 'grid')
    {
        return [];
    }
    const [u0, v0, u1, v1] = d.area;
    return [
        ...steps(u0, u1, d.stepU).slice(1).map((u): Rect => [u, v0, u, v1]),
        ...steps(v0, v1, d.stepV).slice(1).map((v): Rect => [u0, v, u1, v]),
    ];
}

function detailSize(d: Detail): number
{
    if (d.kind === 'rects')
    {
        return Math.max(...d.rects.map((r) => Math.min(r[2] - r[0], r[3] - r[1])));
    }
    //A pattern needs both its line and its gap to show; half the pitch is the size of the average of the two.
    return (d.kind === 'stripes' ? d.step : Math.min(d.stepU, d.stepV)) / 2;
}

//Details are drawn in the two model axes the host face is most square to; the plane gives the third.
function onPlane(plane: Plane): (u: number, v: number) => Vec3
{
    const { n, d } = plane;
    const [ax, ay, az] = n.map(Math.abs);
    if (az >= ax && az >= ay)
    {
        return (u, v) => [u, v, (d - n[0] * u - n[1] * v) / n[2]];
    }
    return ax >= ay
        ? (u, v) => [(d - n[1] * u - n[2] * v) / n[0], u, v]
        : (u, v) => [u, (d - n[0] * u - n[2] * v) / n[1], v];
}

//Planes standing on each edge of a convex face, facing inwards: clipping to all of them keeps a detail on its host.
function edgePlanes(points: Vec3[], { n }: Plane): Plane[]
{
    return points.map((a, i) =>
    {
        const b = points[(i + 1) % points.length];
        const e: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const inward: Vec3 = [n[1] * e[2] - n[2] * e[1], n[2] * e[0] - n[0] * e[2], n[0] * e[1] - n[1] * e[0]];
        const len  = Math.hypot(...inward) || 1;
        const unit: Vec3 = [inward[0] / len, inward[1] / len, inward[2] / len];
        return { n: unit, d: unit[0] * a[0] + unit[1] * a[1] + unit[2] * a[2] };
    });
}

export function placeHomeModel(model: HomeModel, at: Placement): PlacedHomeModel
{
    const toMap  = modelToMap(model, at);
    const to3    = ([x, y, z]: Vec3): Vec3 => [...toMap(x, y), z];
    const paints = new Map<string, number>();
    const table: Paint[] = [];
    const paintOf = (name: string, normal: Vec3): number =>
    {
        const key   = `${name}|${normal.map((v) => v.toFixed(3)).join()}`;
        const known = paints.get(key);
        if (known !== undefined)
        {
            return known;
        }
        paints.set(key, table.length);
        table.push({ material: model.materials.get(name)!, normal });
        return table.length - 1;
    };

    const faces = rawFaces(model).map((raw): ModelFace =>
    {
        const points = raw.points.map(to3);
        const plane  = planeOf(points)!;
        const lift   = onPlane(raw.plane);
        const compiled = raw.details.map((d): ModelDetail => ({
            paint:  paintOf(d.material, plane.n),
            polys:  detailRects(d).map(([u0, v0, u1, v1]) =>
                [lift(u0, v0), lift(u1, v0), lift(u1, v1), lift(u0, v1)].map(to3)),
            lines:  detailLines(d).map(([u0, v0, u1, v1]): [Vec3, Vec3] => [to3(lift(u0, v0)), to3(lift(u1, v1))]),
            widthM: d.kind === 'grid' ? d.width : 0,
            sizeM:  detailSize(d),
        }));
        return {
            points,
            plane,
            paint:       paintOf(raw.material, plane.n),
            doubleSided: raw.doubleSided,
            details:     edgePlanes(points, plane).reduce(clipDetails, compiled),
        };
    });

    const bsp = buildBsp(faces);
    const toFootprint = (ring: Point[]): Point[] => ring.map(([x, y]) => toMap(x, y));
    return {
        bsp,
        paints:    table,
        footprint: toFootprint(model.simplified.footprint),
        height:    model.simplified.height,
        volumes:   model.simplified.volumes.map((v) => ({ footprint: toFootprint(v.footprint), height: v.height })),
        extent:    modelExtent(bsp),
    };
}
