import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { interpretBuildings, renderBuildings, shapesSvg, type Building, type RawBuilding } from '../src/scene/buildings';
import { homeModelSource } from '../src/core/config/helios-config';
import type { Point } from '../src/core/render-kit/geometry';
import { parseHomeModel } from '../src/scene/home-model/format';
import { modelToMap, placeHomeModel } from '../src/scene/home-model/place';
import { homeModelBuilding, shadowCasters } from '../src/scene/home-model/home';
import { loadHomeModel } from '../src/scene/home-model/source';
import { clearHomeLot } from '../src/scene/home-model/surroundings';
import { groundTint } from '../src/scene/ground-render';
import { eyePosition, homeTint, renderHomeModel, type ModelLight } from '../src/scene/home-model/paint';
import { planeSide, walkBsp, type ModelFace, type Vec3 } from '../src/scene/home-model/bsp';
import { SceneCamera } from '../src/scene/projection';

const SAMPLE = readFileSync(new URL('./fixtures/sample-house.json', import.meta.url), 'utf8');
const sample = (): any => JSON.parse(SAMPLE);
const AT_HOME = { rotationDeg: 0, eastM: 0, northM: 0 };
const NOON: ModelLight = { sunAzimuth: 180, sunAltitude: 50, saturate: 1, brightness: 1 };
const PALETTE = { home: '#488fc2', neighbor: '#cccccc' };

function camera(bearing: number, zoom = 8, tilt = 60): SceneCamera
{
    const cam = new SceneCamera();
    cam.zoom = zoom;
    cam.pxPerMetre = 3.4 * zoom;
    cam.setPose(bearing, tilt);
    cam.setViewport(900, 700);
    return cam;
}

const square = (cx: number, cy: number, half: number, distanceM = Math.hypot(cx, cy) - half): RawBuilding => ({
    footprint:  [[cx - half, cy - half], [cx + half, cy - half], [cx + half, cy + half], [cx - half, cy + half]],
    centerX:    cx,
    centerY:    cy,
    distanceM:  Math.max(0, distanceM),
    osmHeightM: 6,
});

describe('home model validation', () =>
{
    it('accepts the sample house', () =>
    {
        const model = parseHomeModel(sample());
        expect(model.parts).toHaveLength(8);
        expect(model.simplified.volumes).toHaveLength(2);
        expect(model.materials.get('glass')).toEqual({ color: '#a9bac2', opacity: 0.6, shaded: false });
    });

    it.each<[string, (m: any) => void, RegExp]>([
        ['another format',           (m) => { m.format = 'something'; },                    /^format:/],
        ['a later version',          (m) => { m.version = 2; },                             /^version:/],
        ['no parts',                 (m) => { m.parts = []; },                              /^parts:/],
        ['an unknown material',      (m) => { m.parts[0].material = 'gold'; },              /^parts\[0\]\.material:/],
        ['a colour by name',         (m) => { m.materials.render = 'white'; },              /^materials\.render:/],
        ['a box inside out',         (m) => { m.parts[3].from = [9, 1.4, 0]; },             /^parts\[3\]:/],
        ['a coordinate as text',     (m) => { m.parts[3].to[0] = '8'; },                    /^parts\[3\]\.to\[0\]:/],
        ['a detail with no face',    (m) => { delete m.parts[0].details[0].on; },           /details\[0\]\.on:/],
        ['a pattern without end',    (m) => { m.parts[0].details[0].stepU = 0; },           /details\[0\]\.stepU:/],
        ['no simplified shape',      (m) => { delete m.simplified; },                       /^simplified:/],
    ])('rejects %s and names the field', (_, damage, message) =>
    {
        const broken = sample();
        damage(broken);
        expect(() => parseHomeModel(broken)).toThrow(message);
    });

    it('rejects a free polygon that is not flat, or not convex', () =>
    {
        const warped = sample();
        warped.parts[1].points[0][2] += 0.5;
        expect(() => placeHomeModel(parseHomeModel(warped), AT_HOME)).toThrow(/^parts\[1\]\.points:.*plane/);
        const dented = sample();
        dented.parts[2].points = [[0, 0, 2], [4, 0, 2], [1, 1, 2], [0, 4, 2]];
        expect(() => placeHomeModel(parseHomeModel(dented), AT_HOME)).toThrow(/^parts\[2\]\.points:.*convex/);
    });
});

describe('home model placement', () =>
{
    const at = (frontAzimuth: number, placement = AT_HOME): (x: number, y: number) => Point =>
        modelToMap({ frontAzimuth, anchor: [6, 5] }, placement);
    const close = (p: Point, q: Point): void =>
    {
        expect(p[0]).toBeCloseTo(q[0], 6);
        expect(p[1]).toBeCloseTo(q[1], 6);
    };

    it('puts the anchor on the home point whichever way the house faces', () =>
    {
        [0, 90, 200, 271].forEach((azimuth) => close(at(azimuth)(6, 5), [0, 0]));
    });

    it('turns the street side to the front azimuth, with x running right as seen from the street', () =>
    {
        close(at(180)(6, 4), [0, -1]);
        close(at(180)(7, 5), [1, 0]);
        close(at(90)(6, 4), [1, 0]);
        close(at(90)(7, 5), [0, 1]);
        close(at(0)(6, 4), [0, 1]);
        close(at(0)(7, 5), [-1, 0]);
    });

    it('adds the configured rotation clockwise, then the offsets', () =>
    {
        close(at(90, { rotationDeg: 90, eastM: 2, northM: -3 })(6, 4), [2, -4]);
    });

    it('never mirrors the house', () =>
    {
        const { footprint } = placeHomeModel(parseHomeModel(sample()), { rotationDeg: 33, eastM: 1, northM: 2 });
        const area = footprint.reduce((sum, p, i) =>
        {
            const q = footprint[(i + 1) % footprint.length];
            return sum + p[0] * q[1] - q[0] * p[1];
        }, 0) / 2;
        expect(area).toBeCloseTo(120, 6);
    });

    it('reads its four settings, and ignores anything unusable', () =>
    {
        expect(homeModelSource({} as any)).toBeNull();
        expect(homeModelSource({ 'home-model': '  ' } as any)).toBeNull();
        expect(homeModelSource({
            'home-model': '/local/a.json', 'home-model-rotation': '12.5', 'home-model-offset-east': 'x', 'home-model-offset-north': -1.5,
        } as any)).toEqual({ url: '/local/a.json', rotationDeg: 12.5, eastM: 0, northM: -1.5 });
    });
});

describe('home model paint order', () =>
{
    const placed = placeHomeModel(parseHomeModel(sample()), AT_HOME);
    const BEARINGS = Array.from({ length: 24 }, (_, i) => i * 15);

    //Where the ray from the eye through `target` meets a face, as a share of the way to it; null when it misses.
    function hit(face: ModelFace, eye: Vec3, target: Vec3): number | null
    {
        const a = planeSide(eye, face.plane);
        const b = planeSide(target, face.plane);
        if (Math.abs(a - b) < 1e-9)
        {
            return null;
        }
        const t = a / (a - b);
        const p = eye.map((v, i) => v + (target[i] - v) * t) as Vec3;
        const inside = face.points.every((q, i) =>
        {
            const r = face.points[(i + 1) % face.points.length];
            const e = [r[0] - q[0], r[1] - q[1], r[2] - q[2]];
            const w = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
            const { n } = face.plane;
            return (e[1] * w[2] - e[2] * w[1]) * n[0] + (e[2] * w[0] - e[0] * w[2]) * n[1] + (e[0] * w[1] - e[1] * w[0]) * n[2] > 1e-6;
        });
        return t > 0 && inside ? t : null;
    }

    it.each(BEARINGS)('paints every nearer face after the ones it hides at bearing %i', (bearing) =>
    {
        const eye   = eyePosition(camera(bearing));
        const order: ModelFace[] = [];
        walkBsp(placed.bsp, eye, (f) => order.push(f));
        expect(order.length).toBeGreaterThan(8);

        let overlaps = 0;
        Array.from({ length: 41 * 41 * 7 }, (_, i): Vec3 =>
            [(i % 41) * 0.35 - 7, (Math.floor(i / 41) % 41) * 0.3 - 6, Math.floor(i / 1681) + 0.07]).forEach((target) =>
        {
            const along = order.flatMap((f) => hit(f, eye, target) ?? []);
            overlaps += along.length > 1 ? 1 : 0;
            along.slice(1).forEach((t, i) => expect(t).toBeLessThanOrEqual(along[i] + 1e-6));
        });
        expect(overlaps).toBeGreaterThan(100);
    });

    it('agrees with the projection on where the eye is', () =>
    {
        [0, 40, 135, 290].forEach((bearing) =>
        {
            const cam = camera(bearing);
            const eye = eyePosition(cam);
            const [a, b] = [0.2, 0.6].map((t) => cam.project(eye[0] * (1 - t), eye[1] * (1 - t), eye[2] * (1 - t)));
            expect(a[0]).toBeCloseTo(b[0], 6);
            expect(a[1]).toBeCloseTo(b[1], 6);
        });
    });

    it('draws a detail straight after the face that carries it', () =>
    {
        const shapes = renderHomeModel(camera(0), placed, NOON, 1);
        const firstDetail = shapes.findIndex((s) => s.tag === 'path' && s.fill === 'none');
        expect(firstDetail).toBeGreaterThan(0);
        expect(shapes[firstDetail - 1].tag).toBe('polygon');
    });

    it('leaves out details too small to see', () =>
    {
        const paths = (zoom: number): number =>
            renderHomeModel(camera(0, zoom), placed, NOON, 1).filter((s) => s.tag === 'path').length;
        expect(paths(1)).toBeLessThan(paths(8));
    });

    it('rises with the growth animation and is flat at the start', () =>
    {
        const span = (growth: number): number =>
        {
            const ys = renderHomeModel(camera(0), placed, NOON, growth).filter((s) => s.tag === 'polygon')
                .flatMap((s) => s.geom.split(' ').map((p) => Number(p.split(',')[1])));
            return Math.min(...ys);
        };
        expect(span(0)).toBeGreaterThan(span(0.5));
        expect(span(0.5)).toBeGreaterThan(span(1));
    });

    it('lights the side the sun is on', () =>
    {
        const front = (sunAzimuth: number): string =>
            renderHomeModel(camera(0), placed, { ...NOON, sunAzimuth, sunAltitude: 30 }, 1).find((s) => s.tag === 'polygon')!.fill;
        expect(front(180)).not.toBe(front(0));
    });

    it('is as dark as the ground around it at night, not darker', () =>
    {
        const rgb = (altitude: number): number[] => homeTint('#e0dccf', altitude, 1).match(/\d+/g)!.slice(0, 3).map(Number);
        const hex = (value: string): number[] => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16));
        expect(rgb(-30)).toEqual(hex(groundTint('#e0dccf', -30)));
        //No jump where the daytime tint takes over.
        [0, 6].forEach((at) => rgb(at - 0.01).forEach((v, i) => expect(Math.abs(v - rgb(at + 0.01)[i])).toBeLessThan(2)));
    });
});

describe('home model in the scene', () =>
{
    const OPTS = { radiusM: 200, count: 50, realSize: true, fixedHeightM: 6, clusterRadiusM: 0 };
    const placed = placeHomeModel(parseHomeModel(sample()), AT_HOME);
    const home: Building = { footprint: placed.footprint, height: placed.height, isHome: true, centerX: 0, centerY: 0, model: placed };

    it('stands alone where the map has nothing', () =>
    {
        expect(interpretBuildings([], { ...OPTS, home })).toEqual([home]);
    });

    it('takes the mapped house off its lot and keeps the neighbours', () =>
    {
        const next = square(30, 0, 5);
        expect(clearHomeLot([square(0.5, 0, 5), next], placed.footprint)).toEqual([next]);
    });

    it('removes a generously traced outline that holds the home point', () =>
    {
        expect(clearHomeLot([square(0, 0, 6.8)], placed.footprint)).toEqual([]);
    });

    it('cuts only its own lot out of a terrace traced as one outline', () =>
    {
        const row: RawBuilding = { ...square(0, 0, 5), footprint: [[-40, -5], [40, -5], [40, 5], [-40, 5]] };
        const left = clearHomeLot([row], placed.footprint);
        expect(left).toHaveLength(2);
        expect(left.map((b) => Math.round(Math.abs(b.centerX)))).toEqual([23, 23]);
        left.forEach((b) => expect(b.distanceM).toBeCloseTo(6, 3));
    });

    it('paints as one block between what is behind it and what is in front', () =>
    {
        const buildings = [home, ...interpretBuildings([square(0, 22, 5), square(0, -22, 5)], { ...OPTS, home }).slice(1)];
        const cam = camera(0, 3);
        const svg = (list: Building[]): string[] => renderBuildings(cam, list, 45, PALETTE, 1).map((s) => s.geom);
        const all   = svg(buildings);
        const model = renderHomeModel(cam, placed, { ...NOON, sunAltitude: 45 }, 1).map((s) => s.geom);
        const start = all.indexOf(model[0]);
        expect(all.slice(start, start + model.length)).toEqual(model);
        expect(start).toBeGreaterThan(0);
        expect(start + model.length).toBeLessThan(all.length);
    });

    it('casts its shade from the simplified volumes', () =>
    {
        const plain = interpretBuildings([square(0, 0, 5)], OPTS);
        expect(shadowCasters(plain)).toBe(plain);
        expect(shadowCasters([home]).map((c) => c.height)).toEqual([6, 1]);
    });
});

describe('home model loading', () =>
{
    const source = (url: string): any => ({ url, ...AT_HOME });
    beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => undefined); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it('fetches once however many cards ask, then serves the placed house', async () =>
    {
        const fetched = vi.fn(async () => ({ ok: true, json: async () => sample() }));
        vi.stubGlobal('fetch', fetched);
        expect(homeModelBuilding(source('/ok.json'))).toBeUndefined();
        await Promise.all([loadHomeModel('/ok.json'), loadHomeModel('/ok.json')]);
        expect(fetched).toHaveBeenCalledTimes(1);
        const home = homeModelBuilding(source('/ok.json'));
        expect(home?.isHome).toBe(true);
        expect(homeModelBuilding(source('/ok.json'))).toBe(home);
    });

    it.each<[string, () => Promise<any>]>([
        ['missing',     async () => ({ ok: false, status: 404 })],
        ['not JSON',    async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } })],
        ['invalid',     async () => ({ ok: true, json: async () => ({ format: 'nope' }) })],
        ['unreachable', async () => { throw new TypeError('offline'); }],
    ])('falls back to the normal block with one warning when the file is %s', async (name, reply) =>
    {
        const url = `/${name}.json`;
        vi.stubGlobal('fetch', vi.fn(reply));
        await loadHomeModel(url);
        await loadHomeModel(url);
        expect(console.warn).toHaveBeenCalledTimes(1);
        expect(homeModelBuilding(source(url))).toBeNull();

        const raw  = [square(0, 0, 5), square(30, 0, 5)];
        const opts = { radiusM: 200, count: 50, realSize: true, fixedHeightM: 6, clusterRadiusM: 0 };
        const draw = (list: Building[]): string => shapesSvg(renderBuildings(camera(40, 1), list, 45, PALETTE, 1));
        expect(draw(interpretBuildings(raw, { ...opts, home: homeModelBuilding(source(url)) ?? undefined })))
            .toBe(draw(interpretBuildings(raw, opts)));
    });
});
