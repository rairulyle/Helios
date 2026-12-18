import * as polygonClipping from 'polygon-clipping';
import { pointInPolygon, type Point } from '../../core/render-kit/geometry';
import { distanceToHome, type RawBuilding } from '../buildings';

//A mapped outline mostly under the model is a drawing of the same house.
const SAME_HOUSE_OVERLAP = 0.5;
//The outline holding the home point is the house even when traced generously, but not when it spans a whole row.
const SAME_HOUSE_MAX_AREA = 1.6;
//What is left beside the model once its lot is cut out of a row: smaller scraps are tracing error, not houses.
const MIN_REMAINDER_M2 = 12;

type ClipRing = [number, number][];

const ringArea = (ring: Point[]): number => Math.abs(ring.reduce((sum, p, i) =>
{
    const q = ring[(i + 1) % ring.length];
    return sum + p[0] * q[1] - q[0] * p[1];
}, 0)) / 2;

const polygonsArea = (polys: ClipRing[][]): number =>
    polys.reduce((sum, rings) => sum + rings.reduce((a, r, i) => a + (i === 0 ? ringArea(r) : -ringArea(r)), 0), 0);

function pieceOf(source: RawBuilding, outer: ClipRing): RawBuilding
{
    const open      = outer.slice(0, -1).map(([x, y]): Point => [x, y]);
    const footprint = open.reduce((sum, p, i) =>
    {
        const q = open[(i + 1) % open.length];
        return sum + p[0] * q[1] - q[0] * p[1];
    }, 0) < 0 ? open.reverse() : open;
    return {
        ...source,
        footprint,
        centerX:   footprint.reduce((sum, p) => sum + p[0], 0) / footprint.length,
        centerY:   footprint.reduce((sum, p) => sum + p[1], 0) / footprint.length,
        distanceM: distanceToHome(footprint),
    };
}

//The mapped buildings with the model's own house taken out. Maps often trace a terrace as one outline: there only
//the model's lot is cut away and the adjoining houses stay.
export function clearHomeLot(raw: RawBuilding[], lot: Point[]): RawBuilding[]
{
    const lotArea = ringArea(lot);
    const lotPoly = [lot as ClipRing];
    return raw.flatMap((b) =>
    {
        const poly = [b.footprint as ClipRing];
        try
        {
            const overlap = polygonsArea(polygonClipping.intersection(poly, lotPoly) as ClipRing[][]);
            if (overlap < 0.01)
            {
                return [b];
            }
            const area     = ringArea(b.footprint);
            const holdsPin = pointInPolygon(0, 0, b.footprint);
            if (overlap >= area * SAME_HOUSE_OVERLAP || (holdsPin && area <= lotArea * SAME_HOUSE_MAX_AREA))
            {
                return [];
            }
            return (polygonClipping.difference(poly, lotPoly) as ClipRing[][])
                .filter((rings) => polygonsArea([rings]) >= MIN_REMAINDER_M2)
                .map((rings) => pieceOf(b, rings[0]));
        }
        catch
        {
            return [b];
        }
    }).sort((a, b) => a.distanceM - b.distanceM);
}
