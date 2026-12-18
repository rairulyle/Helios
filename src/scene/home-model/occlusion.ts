//What the sky overlays pass behind. They are drawn above the scene, so the house cannot cover them by itself.

import { convexPieces, type Vec3 } from './bsp';
import type { Volume } from './format';

const _blocks = new WeakMap<Volume[], Volume[]>();

function convexBlocks(volumes: Volume[]): Volume[]
{
    const known = _blocks.get(volumes);
    if (known)
    {
        return known;
    }
    const blocks = volumes.flatMap(({ footprint, height }) => convexPieces(footprint).map((piece) => ({ footprint: piece, height })));
    _blocks.set(volumes, blocks);
    return blocks;
}

//Whether the straight line from `eye` to `point` runs through a convex block standing on the ground, its outline
//counter-clockwise as the format reader leaves it.
function crosses(eye: Vec3, point: Vec3, { footprint, height }: Volume): boolean
{
    const [e, n, u] = eye;
    const [de, dn, du] = [point[0] - e, point[1] - n, point[2] - u];
    //Each side keeps the part of the line where `at + along * t` is positive.
    const sides = footprint.map(([x, y], i) =>
    {
        const [nx, ny] = footprint[(i + 1) % footprint.length];
        return {
            at:    (nx - x) * (n - y) - (ny - y) * (e - x),
            along: (nx - x) * dn - (ny - y) * de,
        };
    }).concat({ at: height - u, along: -du }, { at: u, along: du });
    const [from, to] = sides.reduce(([lo, hi], { at, along }) =>
    {
        if (along === 0)
        {
            return at > 0 ? [lo, hi] : [1, 0];
        }
        return along > 0 ? [Math.max(lo, -at / along), hi] : [lo, Math.min(hi, -at / along)];
    }, [0, 1]);
    return to - from > 1e-6;
}

export function isBehind(eye: Vec3, point: Vec3, volumes: Volume[]): boolean
{
    return convexBlocks(volumes).some((block) => crosses(eye, point, block));
}
