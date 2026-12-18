import type { Point } from '../../core/render-kit/geometry';
import type { Vec3 } from './bsp';

export const HOME_MODEL_FORMAT  = 'helios-home-model';
export const HOME_MODEL_VERSION = 1;

export type Direction = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export type Rect      = [number, number, number, number];

export interface Material
{
    color:   string;
    opacity: number;
    //Never lit by the sun: floors under a roof, recesses the simplified shadow cannot reach.
    shaded:  boolean;
}

export type Detail = { on: Direction | null; material: string } & (
    | { kind: 'rects';   rects: Rect[] }
    | { kind: 'stripes'; area: Rect; along: 'u' | 'v'; step: number; width: number }
    | { kind: 'grid';    area: Rect; stepU: number; stepV: number; width: number }
);

export interface Extrusion
{
    shape:    'extrusion';
    plane:    'xy' | 'yz' | 'xz';
    outline:  Point[];
    from:     number;
    to:       number;
    material: string;
    //Material per direction; null leaves that face out.
    faces:    Partial<Record<Direction, string | null>>;
    details:  Detail[];
}

export interface FreePolygon
{
    shape:       'polygon';
    points:      Vec3[];
    material:    string;
    doubleSided: boolean;
    details:     Detail[];
}

export interface Volume
{
    footprint: Point[];
    height:    number;
}

export interface HomeModel
{
    frontAzimuth: number;
    anchor:       Point;
    materials:    Map<string, Material>;
    parts:        (Extrusion | FreePolygon)[];
    simplified:   Volume & { volumes: Volume[] };
}

const DIRECTIONS: readonly Direction[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];
const MAX_COORD_M = 500;
const MAX_PARTS   = 1000;
const MAX_ITEMS   = 500;
const PLANARITY_M = 5e-4;

type Raw = Record<string, unknown>;

function fail(path: string, expected: string): never
{
    throw new Error(`${path}: expected ${expected}`);
}

function record(raw: unknown, path: string): Raw
{
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Raw : fail(path, 'an object');
}

function list(raw: unknown, path: string, min: number, max = MAX_ITEMS): unknown[]
{
    return Array.isArray(raw) && raw.length >= min && raw.length <= max
        ? raw
        : fail(path, `a list of ${min} to ${max} items`);
}

function num(raw: unknown, path: string, min = -MAX_COORD_M, max = MAX_COORD_M): number
{
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= min && raw <= max
        ? raw
        : fail(path, `a number from ${min} to ${max}`);
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], path: string): T
{
    return allowed.includes(raw as T) ? raw as T : fail(path, `one of ${allowed.join(', ')}`);
}

const tuple = (raw: unknown, size: number, path: string): number[] =>
    list(raw, path, size, size).map((v, i) => num(v, `${path}[${i}]`));

const point = (raw: unknown, path: string): Point => tuple(raw, 2, path) as Point;
const vec3  = (raw: unknown, path: string): Vec3 => tuple(raw, 3, path) as Vec3;

function rect(raw: unknown, path: string): Rect
{
    const r = tuple(raw, 4, path) as Rect;
    return r[0] < r[2] && r[1] < r[3] ? r : fail(path, '[u0, v0, u1, v1] with u0 < u1 and v0 < v1');
}

//Counter-clockwise, whichever way it was written, so every face derived from it looks outwards.
function outline(raw: unknown, path: string): Point[]
{
    const ring = list(raw, path, 3, 200).map((p, i) => point(p, `${path}[${i}]`));
    const area = ring.reduce((sum, p, i) =>
    {
        const q = ring[(i + 1) % ring.length];
        return sum + p[0] * q[1] - q[0] * p[1];
    }, 0);
    if (Math.abs(area) < 1e-6)
    {
        fail(path, 'an outline that encloses an area');
    }
    return area < 0 ? [...ring].reverse() : ring;
}

function material(raw: unknown, path: string): Material
{
    const r = typeof raw === 'string' ? { color: raw } : record(raw, path);
    if (typeof r.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(r.color))
    {
        fail(path, 'a colour as #rrggbb');
    }
    return {
        color:   r.color,
        opacity: 'opacity' in r ? num(r.opacity, `${path}.opacity`, 0, 1) : 1,
        shaded:  'shaded' in r && r.shaded === true,
    };
}

function materialName(raw: unknown, known: Map<string, Material>, path: string): string
{
    return typeof raw === 'string' && known.has(raw) ? raw : fail(path, 'the name of a listed material');
}

function detail(raw: unknown, known: Map<string, Material>, needsDirection: boolean, path: string): Detail
{
    const r    = record(raw, path);
    const kind = oneOf(r.kind, ['rects', 'stripes', 'grid'] as const, `${path}.kind`);
    const base = {
        on:       needsDirection ? oneOf(r.on, DIRECTIONS, `${path}.on`) : null,
        material: materialName(r.material, known, `${path}.material`),
    };
    if (kind === 'rects')
    {
        return { ...base, kind, rects: list(r.rects, `${path}.rects`, 1).map((v, i) => rect(v, `${path}.rects[${i}]`)) };
    }
    const area  = rect(r.area, `${path}.area`);
    const width = num(r.width, `${path}.width`, 0.001, 10);
    const step  = (key: string, extent: number): number => num(r[key], `${path}.${key}`, extent / MAX_ITEMS, MAX_COORD_M);
    if (kind === 'stripes')
    {
        const along = oneOf(r.along, ['u', 'v'] as const, `${path}.along`);
        return { ...base, kind, area, width, along, step: step('step', along === 'u' ? area[3] - area[1] : area[2] - area[0]) };
    }
    return { ...base, kind, area, width, stepU: step('stepU', area[2] - area[0]), stepV: step('stepV', area[3] - area[1]) };
}

function part(raw: unknown, known: Map<string, Material>, path: string): Extrusion | FreePolygon
{
    const r       = record(raw, path);
    const shape   = oneOf(r.shape, ['box', 'extrusion', 'polygon'] as const, `${path}.shape`);
    const name    = materialName(r.material, known, `${path}.material`);
    const details = list(r.details ?? [], `${path}.details`, 0)
        .map((d, i) => detail(d, known, shape !== 'polygon', `${path}.details[${i}]`));

    if (shape === 'polygon')
    {
        const points = list(r.points, `${path}.points`, 3, 50).map((p, i) => vec3(p, `${path}.points[${i}]`));
        return { shape, points, material: name, doubleSided: r.doubleSided === true, details };
    }

    const faces = Object.fromEntries(Object.entries(record(r.faces ?? {}, `${path}.faces`)).map(([key, value]) =>
        [oneOf(key, DIRECTIONS, `${path}.faces`), value === null ? null : materialName(value, known, `${path}.faces.${key}`)]));
    if (shape === 'box')
    {
        const a = vec3(r.from, `${path}.from`);
        const b = vec3(r.to, `${path}.to`);
        if (a.some((v, i) => v >= b[i]))
        {
            fail(path, '"from" below "to" on every axis');
        }
        return {
            shape:   'extrusion',
            plane:   'xy',
            outline: [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]],
            from:    a[2],
            to:      b[2],
            material: name,
            faces,
            details,
        };
    }
    const from = num(r.from, `${path}.from`);
    const to   = num(r.to, `${path}.to`);
    if (from >= to)
    {
        fail(path, '"from" below "to"');
    }
    return {
        shape,
        plane:   oneOf(r.plane, ['xy', 'yz', 'xz'] as const, `${path}.plane`),
        outline: outline(r.outline, `${path}.outline`),
        from,
        to,
        material: name,
        faces,
        details,
    };
}

function volume(raw: unknown, path: string): Volume
{
    const r = record(raw, path);
    return { footprint: outline(r.footprint, `${path}.footprint`), height: num(r.height, `${path}.height`, 0.1, 200) };
}

//Largest distance of a ring's points from the plane through it, for a message better than a garbled face.
export function assertFlat(points: Vec3[], distance: (p: Vec3) => number, path: string): void
{
    if (points.some((p) => Math.abs(distance(p)) > PLANARITY_M))
    {
        fail(path, 'points that lie in one plane');
    }
}

//A face the tree cuts must stay one face, which only a convex one does. Extrusions are split on their own.
export function assertConvex(points: Vec3[], normal: Vec3, path: string): void
{
    const turnsBack = points.some((a, i) =>
    {
        const b = points[(i + 1) % points.length];
        const c = points[(i + 2) % points.length];
        const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const [vx, vy, vz] = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
        return (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2] < -1e-6;
    });
    if (turnsBack)
    {
        fail(path, 'a convex polygon');
    }
}

//Throws an Error naming the offending field. Everything the painter later relies on is established here.
export function parseHomeModel(raw: unknown): HomeModel
{
    const r = record(raw, 'model');
    if (r.format !== HOME_MODEL_FORMAT)
    {
        fail('format', `"${HOME_MODEL_FORMAT}"`);
    }
    if (r.version !== HOME_MODEL_VERSION)
    {
        fail('version', String(HOME_MODEL_VERSION));
    }
    const materials  = new Map(Object.entries(record(r.materials, 'materials'))
        .map(([name, value]) => [name, material(value, `materials.${name}`)]));
    const simplified = volume(r.simplified, 'simplified');
    const volumes    = list((r.simplified as Raw).volumes ?? [], 'simplified.volumes', 0, 50)
        .map((v, i) => volume(v, `simplified.volumes[${i}]`));
    return {
        frontAzimuth: num(r.frontAzimuth, 'frontAzimuth', -360, 360),
        anchor:       point(r.anchor, 'anchor'),
        materials,
        parts:        list(r.parts, 'parts', 1, MAX_PARTS).map((p, i) => part(p, materials, `parts[${i}]`)),
        simplified:   { ...simplified, volumes: volumes.length > 0 ? volumes : [simplified] },
    };
}
