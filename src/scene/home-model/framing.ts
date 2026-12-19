//Where the camera aims when a detailed home is loaded: the house, not its ground point, sits in the middle of what
//the chips leave free, and `scene-zoom: fit` magnifies it to fill that space.

import type { Point } from '../../core/render-kit/geometry';
import { SceneCamera } from '../projection';
import type { BspNode, Vec3 } from './bsp';

export interface Area
{
    left:   number;
    top:    number;
    right:  number;
    bottom: number;
}

const FIT_MARGIN_X  = 0.08;
const FIT_MARGIN_Y  = 0.04;
const FIT_ZOOM_MIN  = 0.5;
const FIT_ZOOM_MAX  = 16;
//The bearings a full turn is judged on.
const TURN_DEG      = Array.from({ length: 36 }, (_, i) => i * 10);

function convexHull(points: Point[]): Point[]
{
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const chain  = (ordered: Point[]): Point[] => ordered.reduce<Point[]>((out, p) =>
    {
        while (out.length >= 2)
        {
            const [a, b] = out.slice(-2);
            if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0)
            {
                break;
            }
            out.pop();
        }
        out.push(p);
        return out;
    }, []);
    return sorted.length < 3 ? sorted : [...chain(sorted).slice(0, -1), ...chain(sorted.reverse()).slice(0, -1)];
}

const facePoints = (node: BspNode | null): Vec3[] => node
    ? [...node.faces.flatMap((f) => f.points), ...facePoints(node.front), ...facePoints(node.back)]
    : [];

//The few corners that can ever be the outermost one on screen: the outline at each height.
export function outermostPoints(points: Vec3[]): Vec3[]
{
    const levels = points.reduce((map, [x, y, z]) =>
    {
        const key  = z.toFixed(2);
        const ring = map.get(key) ?? [];
        ring.push([x, y]);
        return map.set(key, ring);
    }, new Map<string, Point[]>());
    return [...levels].flatMap(([z, ring]) => convexHull(ring).map(([x, y]): Vec3 => [x, y, Number(z)]));
}

export const modelExtent = (bsp: BspNode | null): Vec3[] => outermostPoints(facePoints(bsp));

//On-screen box of the points, from the camera's own anchor.
export function boundsOf(cam: SceneCamera, points: Vec3[]): Area
{
    return points.reduce((box, [x, y, z]) =>
    {
        const p  = cam.project3(x, y, z);
        const dx = p.x - cam.centreX;
        const dy = p.y - cam.centreY;
        return {
            left:   Math.min(box.left, dx),
            top:    Math.min(box.top, dy),
            right:  Math.max(box.right, dx),
            bottom: Math.max(box.bottom, dy),
        };
    }, { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
}

//Screen point the camera has to anchor the home on for the points to sit in the middle of the area.
export function centredAnchor(cam: SceneCamera, points: Vec3[], area: Area): { x: number; y: number }
{
    const box = boundsOf(cam, points);
    return {
        x: (area.left + area.right - box.left - box.right) / 2,
        y: (area.top + area.bottom - box.top - box.bottom) / 2,
    };
}

//The same camera at every bearing of a full turn.
export function fullTurn(tiltDeg: number, pxPerMetre: number): SceneCamera[]
{
    return TURN_DEG.map((bearing) =>
    {
        const cam = new SceneCamera();
        cam.setPose(bearing, tiltDeg);
        cam.pxPerMetre = pxPerMetre;
        cam.setViewport(0, 0);
        return cam;
    });
}

//Largest value up to `full` that passes `fits`, which must fail only upwards; `low` when none does.
export function largest(low: number, full: number, fits: (value: number) => boolean): number
{
    if (fits(full))
    {
        return full;
    }
    return Array.from({ length: 14 }).reduce<[number, number]>(([lo, hi]) =>
    {
        const mid = (lo + hi) / 2;
        return fits(mid) ? [mid, hi] : [lo, mid];
    }, [low, full])[0];
}

//The zoom that fills the area, judged over a full turn so that the house keeps its size while it is dragged round.
//`leavesRoom` can ask for less, given the cameras of that turn.
export function fittedZoom(
    points: Vec3[], area: Area, tiltDeg: number, basePxPerMetre: number,
    leavesRoom: (turn: SceneCamera[]) => boolean = () => true,
): number
{
    const width  = (area.right - area.left) * (1 - 2 * FIT_MARGIN_X);
    const height = (area.bottom - area.top) * (1 - 2 * FIT_MARGIN_Y);
    return largest(FIT_ZOOM_MIN, FIT_ZOOM_MAX, (zoom) =>
    {
        const turn = fullTurn(tiltDeg, basePxPerMetre * zoom);
        return turn.every((cam) =>
        {
            const box = boundsOf(cam, points);
            return box.right - box.left <= width && box.bottom - box.top <= height;
        }) && leavesRoom(turn);
    });
}
