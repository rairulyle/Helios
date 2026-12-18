//Pure HUD layout ramps: canvas-size -> scale factors for the on-map chip cluster and the sun-arc fallback
//radius. No DOM or engine state; the engine measures the viewport and feeds the smaller side in.

//Linear ramp on the smaller CSS side so the chip cluster expands on a kiosk layout: 1.0 below FLOOR
//(standard grid cell), ramping to `max` at TOP. Used for the horizontal spread (max 1.6) and the steeper
//vertical lift (max 2.4); same FLOOR/TOP breakpoints so the two transitions hinge together.
export function clusterScaleRamp(minDim: number, max: number): number
{
    if (!Number.isFinite(minDim) || minDim <= 0)
    {
        return 1.0;
    }
    const FLOOR = 600;
    const TOP   = 1200;
    if (minDim <= FLOOR)
    {
        return 1.0;
    }
    if (minDim >= TOP)
    {
        return max;
    }
    return 1.0 + (max - 1.0) * (minDim - FLOOR) / (TOP - FLOOR);
}

//Stepped canvas-size ramp for the sun arc, used as a fallback before the map projection is ready so the
//first paint has a sane radius. The dynamic projection-probe scale takes over once projection works.
export function steppedArcScale(minDim: number): number
{
    if (!Number.isFinite(minDim) || minDim <= 0)
    {
        return 1.0;
    }
    const SMALL = 360; const FLOOR = 600; const TOP = 1200; const MIN = 0.72; const MAX = 2.2;
    if (minDim <= SMALL)
    {
        return MIN;
    }
    if (minDim <  FLOOR)
    {
        return MIN + (1.0 - MIN) * (minDim - SMALL) / (FLOOR - SMALL);
    }
    if (minDim >= TOP)
    {
        return MAX;
    }
    return 1.0 + (MAX - 1.0) * (minDim - FLOOR) / (TOP - FLOOR);
}

//How far the chip cluster floats above the home's ground point (px). It follows the scene zoom so the pill keeps
//clearing the roof it stands over, until a close view would carry the top chip off the card: from there it stops.
export function clusterLift(zoom: number, liftScale: number, homeY: number, stackGapPx: number): number
{
    const TOP_MARGIN_PX = 48;
    const lift = 28 * liftScale * zoom;
    return zoom <= 2 ? lift : Math.min(lift, Math.max(56 * liftScale, homeY - stackGapPx - TOP_MARGIN_PX));
}

//Which rows of the chip cluster the card shows. `groups` is how many monitoring-group chips there are.
export interface ChipRows
{
    pv:     boolean;
    side:   boolean;
    groups: number;
}

//What surrounds the scene on the card, in px from its top: the bottom chips, and the timeline (or the card's own edge).
export interface SceneChrome
{
    rows:     ChipRows;
    chipsTop: number;
    floor:    number;
}

const CHIP_HALF_HEIGHT_PX = 13;

//The chip cluster pinned to the top of the card, clear of a detailed home: the y of its home pill, and of the edge
//under its last row. Rows are half a stack gap apart, in the order the cluster always has.
export function pinnedCluster({ pv, side, groups }: ChipRows, stackGapPx: number): { homeY: number; bottom: number }
{
    const TOP_PX   = 16;
    const rowPx    = stackGapPx / 2;
    const above    = pv ? 2 : side ? 1 : 0;
    const below    = groups === 0 ? 0 : groups === 2 ? 1 : 2;
    const homeY    = TOP_PX + CHIP_HALF_HEIGHT_PX + above * rowPx;
    return { homeY, bottom: homeY + below * rowPx + CHIP_HALF_HEIGHT_PX };
}

export interface Box
{
    left:   number;
    top:    number;
    right:  number;
    bottom: number;
}

//Where the sun's chip goes over a detailed home: above the disc like everywhere else if that is free, else beside
//it, below it, or out of the way beside or under the pinned chips. `taken` are the centres of the chips that must stay readable.
export function sunChipCentre(
    sun:   { x: number; y: number },
    taken: { x: number; y: number }[],
    card:  Box,
): { x: number; y: number }
{
    const HALF_W = 53;
    const GAP    = 6;
    const REACH  = 22;
    const inCard = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
    const x      = inCard(sun.x, card.left + HALF_W + GAP, card.right - HALF_W - GAP);
    const under  = Math.max(sun.y + REACH, ...taken.map((c) => c.y + CHIP_HALF_HEIGHT_PX + GAP)) + CHIP_HALF_HEIGHT_PX;
    const first  = taken.reduce((top, c) => c.y < top.y ? c : top, taken[0] ?? sun);
    const aside  = (2 * HALF_W + GAP) * (sun.x < first.x ? -1 : 1);
    const spots  = [
        { x, y: sun.y - REACH - CHIP_HALF_HEIGHT_PX },
        { x: sun.x + REACH + HALF_W, y: sun.y },
        { x: sun.x - REACH - HALF_W, y: sun.y },
        { x, y: sun.y + REACH + CHIP_HALF_HEIGHT_PX },
        { x: first.x + aside, y: first.y },
        { x: first.x - aside, y: first.y },
        { x, y: under },
    ];
    const free = ({ x: cx, y: cy }: { x: number; y: number }): boolean =>
        cx - HALF_W >= card.left && cx + HALF_W <= card.right
        && cy - CHIP_HALF_HEIGHT_PX >= card.top && cy + CHIP_HALF_HEIGHT_PX <= card.bottom
        && taken.every((c) => Math.abs(c.x - cx) >= 2 * HALF_W || Math.abs(c.y - cy) >= 2 * CHIP_HALF_HEIGHT_PX);
    return spots.find(free) ?? { x, y: inCard(under, card.top, card.bottom) };
}
