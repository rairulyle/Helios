//The sky dome over a detailed home. Sized to the card alone it is smaller than the house on a close view, and the
//sun path would cut through it. This one stands on the ground around the house and is drawn taller by the height of
//the roof, so the path runs from ground to ground over the top. Directions stay true, only heights are stretched.

import { DEG, SUN_ARC_RADIUS_M } from '../../core/config/constants';
import type { Point } from '../../core/render-kit/geometry';
import { centredAnchor, fullTurn, largest, type Area } from './framing';
import type { Vec3 } from './bsp';
import type { SceneCamera } from '../projection';

export interface SkyDome
{
    //Radius in metres, as a multiple of SUN_ARC_RADIUS_M.
    scale: number;
    //What heights on the dome are multiplied by; 1 is a true half sphere.
    stretch: number;
}

export interface DomeHome
{
    footprint: Point[];
    height:    number;
    extent:    Vec3[];
}

//Kept clear along the card's edges for the sun's disc.
const EDGE_PX     = 10;
//How far past the house's furthest corner the dome reaches, card permitting.
const CLEARANCE   = 1.3;
//And how far it has to reach for the path to stay out of the walls: `scene-zoom: fit` leaves that much room.
const LEAST_CLEARANCE = 1.09;
//The dome gives up this much of its radius to stay on the card, so a view too close to hold it still shows a sun.
const MIN_SHRINK  = 0.4;
//The part of the roof's height the dome keeps while it widens: the sun has to go around the house, but also over it.
const LEAST_RISE  = 0.85;

const SKY = Array.from({ length: 24 }, (_, i) => i * 15 * DEG).flatMap((azimuth) =>
    Array.from({ length: 10 }, (_, i) => i * 10 * DEG).map((altitude): Vec3 => [
        Math.cos(altitude) * Math.sin(azimuth), Math.cos(altitude) * Math.cos(azimuth), Math.sin(altitude),
    ]));

function skyBounds(cam: SceneCamera, { scale, stretch }: SkyDome): Area
{
    const radiusM = SUN_ARC_RADIUS_M * scale;
    const points  = SKY.map(([e, n, u]) => cam.project3(radiusM * e, radiusM * n, radiusM * stretch * u));
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

const reachOf = (home: DomeHome): number => Math.max(...home.footprint.map(([e, n]) => Math.hypot(e, n)));
const raised  = (scale: number, riseM: number): SkyDome => ({ scale, stretch: 1 + riseM / (SUN_ARC_RADIUS_M * scale) });

//Whether a dome stays on the card at every bearing, the house centred in `free`.
function cardHolds(turn: SceneCamera[], home: DomeHome, free: Area, card: Area): (dome: SkyDome) => boolean
{
    const anchors = turn.map((at) => centredAnchor(at, home.extent, free));
    const xs      = anchors.map((a) => a.x);
    const ys      = anchors.map((a) => a.y);
    return (dome) =>
    {
        const sky = skyBounds(turn[0], dome);
        return Math.min(...xs) + sky.left >= card.left + EDGE_PX
            && Math.max(...xs) + sky.right <= card.right - EDGE_PX
            && Math.min(...ys) + sky.top >= card.top + EDGE_PX
            && Math.max(...ys) + sky.bottom <= card.bottom - EDGE_PX;
    };
}

//Whether the sun path has room to go around the house on this card.
export const skyClears = (turn: SceneCamera[], home: DomeHome, free: Area, card: Area): boolean =>
    cardHolds(turn, home, free, card)(raised(reachOf(home) * LEAST_CLEARANCE / SUN_ARC_RADIUS_M, home.height * LEAST_RISE));

//The dome over `home` when the house is centred in `free`: at least as wide as the card-fitted `scale`, wider to
//go around the house, and inside `card` at every bearing, so it never changes size as the scene turns.
export function homeDome(cam: SceneCamera, scale: number, home: DomeHome, free: Area, card: Area): SkyDome
{
    const onCard = cardHolds(fullTurn(cam.tiltDeg, cam.pxPerMetre), home, free, card);
    const wanted = Math.max(scale, reachOf(home) * CLEARANCE / SUN_ARC_RADIUS_M);
    const least  = scale * MIN_SHRINK;
    const widest = largest(least, wanted, (s) => onCard(raised(s, home.height * LEAST_RISE)));
    return raised(widest, largest(0, home.height, (riseM) => onCard(raised(widest, riseM))));
}
