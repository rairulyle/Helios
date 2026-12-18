import type { Point } from '../../core/render-kit/geometry';

export type Vec3 = [number, number, number];

export interface Plane
{
    n: Vec3;
    d: number;
}

export interface ModelDetail
{
    paint:    number;
    polys:    Vec3[][];
    lines:    [Vec3, Vec3][];
    //Line width in metres; unused by polygon details.
    widthM:   number;
    //Smallest feature in metres: the painter drops the detail once it falls under a pixel and a half.
    sizeM:    number;
}

export interface ModelFace
{
    points:      Vec3[];
    plane:       Plane;
    paint:       number;
    doubleSided: boolean;
    details:     ModelDetail[];
}

export interface BspNode
{
    plane: Plane;
    faces: ModelFace[];
    front: BspNode | null;
    back:  BspNode | null;
}

//A millimetre: far below anything drawable, far above float noise on lot-sized coordinates.
const EPS_M = 1e-3;
//Two pieces of a cut detail lap by this much on either side, or their hosts would show through the joint.
const DETAIL_LAP_M = 0.05;
//Splitters tried per node. Testing every face is quadratic per level; a spread sample finds cuts nearly as good.
const MAX_CANDIDATES = 48;
//Cutting a face costs a shape on every frame, an unbalanced tree costs nothing at draw time.
const SPLIT_COST = 40;

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 =>
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp  = (a: Vec3, b: Vec3, t: number): Vec3 =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export const planeSide = (p: Vec3, plane: Plane): number => dot(p, plane.n) - plane.d;

//Newell's method, so a slightly warped quad still yields its best plane. Null for a ring with no area.
export function planeOf(points: Vec3[]): Plane | null
{
    const sum = points.reduce<Vec3>((acc, p, i) =>
    {
        const c = cross(p, points[(i + 1) % points.length]);
        return [acc[0] + c[0], acc[1] + c[1], acc[2] + c[2]];
    }, [0, 0, 0]);
    const len = Math.hypot(...sum);
    if (len < 1e-6)
    {
        return null;
    }
    const n: Vec3 = [sum[0] / len, sum[1] / len, sum[2] / len];
    return { n, d: points.reduce((acc, p) => acc + dot(p, n), 0) / points.length };
}

//The part of a ring on the side of `plane` its normal points to.
export function clipToPlane(points: Vec3[], plane: Plane): Vec3[]
{
    const side = points.map((p) => planeSide(p, plane));
    const out  = points.flatMap((p, i) =>
    {
        const j    = (i + 1) % points.length;
        const kept = side[i] >= 0 ? [p] : [];
        return side[i] * side[j] < 0
            ? [...kept, lerp(p, points[j], side[i] / (side[i] - side[j]))]
            : kept;
    });
    return out.length >= 3 ? out : [];
}

function clipLine([a, b]: [Vec3, Vec3], plane: Plane): [Vec3, Vec3] | null
{
    const sa = planeSide(a, plane);
    const sb = planeSide(b, plane);
    if (sa < 0 && sb < 0)
    {
        return null;
    }
    if (sa >= 0 && sb >= 0)
    {
        return [a, b];
    }
    const cut = lerp(a, b, sa / (sa - sb));
    return sa >= 0 ? [a, cut] : [cut, b];
}

export function clipDetails(details: ModelDetail[], plane: Plane): ModelDetail[]
{
    return details
        .map((d) => ({
            ...d,
            polys: d.polys.map((p) => clipToPlane(p, plane)).filter((p) => p.length > 0),
            lines: d.lines.flatMap((l) =>
            {
                const kept = clipLine(l, plane);
                return kept ? [kept] : [];
            }),
        }))
        .filter((d) => d.polys.length > 0 || d.lines.length > 0);
}

const flip = (p: Plane): Plane => ({ n: [-p.n[0], -p.n[1], -p.n[2]], d: -p.d });

type Side = 'front' | 'back' | 'on' | 'cut';

function classify(face: ModelFace, plane: Plane): Side
{
    const sides = face.points.map((p) => planeSide(p, plane));
    const front = sides.some((s) => s > EPS_M);
    const back  = sides.some((s) => s < -EPS_M);
    if (front && back)
    {
        return 'cut';
    }
    return front ? 'front' : back ? 'back' : 'on';
}

const clipFace = (face: ModelFace, plane: Plane): ModelFace =>
    ({ ...face, points: clipToPlane(face.points, plane), details: clipDetails(face.details, { ...plane, d: plane.d - DETAIL_LAP_M }) });

function pickSplitter(faces: ModelFace[]): Plane
{
    const step = Math.max(1, Math.ceil(faces.length / MAX_CANDIDATES));
    const best = faces
        .filter((_, i) => i % step === 0)
        .reduce<{ plane: Plane; cost: number } | null>((acc, candidate) =>
        {
            const tally = faces.reduce<Record<Side, number>>((t, f) =>
            {
                t[classify(f, candidate.plane)] += 1;
                return t;
            }, { front: 0, back: 0, on: 0, cut: 0 });
            const cost = tally.cut * SPLIT_COST + Math.abs(tally.front - tally.back);
            return !acc || cost < acc.cost ? { plane: candidate.plane, cost } : acc;
        }, null);
    return best!.plane;
}

//Binary space partition: every face ends on a known side of every cut, so a walk from the eye paints strictly far
//to near with no depth comparison, which is what overhangs and walls that enclose each other need.
export function buildBsp(faces: ModelFace[]): BspNode | null
{
    if (faces.length === 0)
    {
        return null;
    }
    const plane   = pickSplitter(faces);
    const reverse = flip(plane);
    const on:    ModelFace[] = [];
    const front: ModelFace[] = [];
    const back:  ModelFace[] = [];
    faces.forEach((f) =>
    {
        const side = classify(f, plane);
        if (side === 'cut')
        {
            front.push(clipFace(f, plane));
            back.push(clipFace(f, reverse));
            return;
        }
        ({ on, front, back })[side].push(f);
    });
    return { plane, faces: on, front: buildBsp(front), back: buildBsp(back) };
}

export function walkBsp(node: BspNode | null, eye: Vec3, visit: (face: ModelFace) => void): void
{
    if (!node)
    {
        return;
    }
    const inFront = planeSide(eye, node.plane) >= 0;
    walkBsp(inFront ? node.back : node.front, eye, visit);
    node.faces
        .filter((f) => f.doubleSided || planeSide(eye, f.plane) > 0)
        .forEach(visit);
    walkBsp(inFront ? node.front : node.back, eye, visit);
}

const turn = (a: Point, b: Point, c: Point): number =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

export const isConvex = (ring: Point[]): boolean =>
    ring.every((p, i) => turn(p, ring[(i + 1) % ring.length], ring[(i + 2) % ring.length]) >= -1e-9);

//Cut a counter-clockwise outline into convex pieces (ear clipping), because only a convex face stays one face when
//the tree cuts it.
export function convexPieces(ring: Point[]): Point[][]
{
    if (isConvex(ring))
    {
        return [ring];
    }
    const n   = ring.length;
    const ear = ring.findIndex((b, i) =>
    {
        const a = ring[(i + n - 1) % n];
        const c = ring[(i + 1) % n];
        return turn(a, b, c) > 1e-9 && !ring.some((p) =>
            p !== a && p !== b && p !== c && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0);
    });
    if (ear < 0)
    {
        return [];
    }
    const triangle = [ring[(ear + n - 1) % n], ring[ear], ring[(ear + 1) % n]];
    return [triangle, ...convexPieces(ring.filter((_, i) => i !== ear))];
}
