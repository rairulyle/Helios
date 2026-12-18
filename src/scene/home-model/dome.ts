//The sky dome over a detailed home. Sized to the card alone it is smaller than the house on a close view, and the
//sun path would cross its front; standing on the roof and reaching around the house, the path passes over it.

import { DEG, SUN_ARC_RADIUS_M } from '../../core/config/constants';
import type { Point } from '../../core/render-kit/geometry';
import { centredAnchor, fullTurn, largest, type Area } from './framing';
import type { Vec3 } from './bsp';
import type { SceneCamera } from '../projection';

export interface SkyDome
{
    //Radius in metres, as a multiple of SUN_ARC_RADIUS_M.
    scale: number;
    //Height of the dome's centre above the ground.
    baseM: number;
}

export interface DomeHome
{
    footprint: Point[];
    height:    number;
    extent:    Vec3[];
}

//Kept clear along the card's edges for the sun's disc.
const EDGE_PX     = 16;
//How far past the house's furthest corner the dome reaches, card permitting.
const CLEARANCE   = 1.15;
//The dome gives up this much of its radius to stay on the card. Past that the lift gives way, so a view too close
//to hold the roof still shows a sun.
const MIN_SHRINK  = 0.4;

const SKY = Array.from({ length: 24 }, (_, i) => i * 15 * DEG).flatMap((azimuth) =>
    Array.from({ length: 10 }, (_, i) => i * 10 * DEG).map((altitude): Vec3 => [
        Math.cos(altitude) * Math.sin(azimuth), Math.cos(altitude) * Math.cos(azimuth), Math.sin(altitude),
    ]));

function skyBounds(cam: SceneCamera, { scale, baseM }: SkyDome): Area
{
    const radiusM = SUN_ARC_RADIUS_M * scale;
    const points  = SKY.map(([e, n, u]) => cam.project3(radiusM * e, radiusM * n, baseM + radiusM * u));
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

//The dome over `home` when the house is centred in `free`: at least as wide as the card-fitted `scale`, wider to
//go around the house, and inside `card` at every bearing, so it never changes size as the scene turns.
export function homeDome(cam: SceneCamera, scale: number, home: DomeHome, free: Area, card: Area): SkyDome
{
    const turn    = fullTurn(cam.tiltDeg, cam.pxPerMetre);
    const anchors = turn.map((at) => centredAnchor(at, home.extent, free));
    const xs      = anchors.map((a) => a.x);
    const ys      = anchors.map((a) => a.y);
    const onCard  = (dome: SkyDome): boolean =>
    {
        const sky = skyBounds(turn[0], dome);
        return Math.min(...xs) + sky.left >= card.left + EDGE_PX
            && Math.max(...xs) + sky.right <= card.right - EDGE_PX
            && Math.min(...ys) + sky.top >= card.top + EDGE_PX
            && Math.max(...ys) + sky.bottom <= card.bottom - EDGE_PX;
    };
    const reachM = Math.max(...home.footprint.map(([e, n]) => Math.hypot(e, n)));
    const wanted = Math.max(scale, reachM * CLEARANCE / SUN_ARC_RADIUS_M);
    const least  = scale * MIN_SHRINK;
    return onCard({ scale: least, baseM: home.height })
        ? { scale: largest(least, wanted, (s) => onCard({ scale: s, baseM: home.height })), baseM: home.height }
        : { scale: least, baseM: largest(0, home.height, (baseM) => onCard({ scale: least, baseM })) };
}
