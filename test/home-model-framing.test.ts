import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEG, SUN_ARC_RADIUS_M } from '../src/core/config/constants';
import { sceneZoom, sceneZoomFits } from '../src/core/config/helios-config';
import { sceneChrome } from '../src/hud/scene-chrome';
import { renderDayCurve, type DayCurveData } from '../src/scene/day-curve';
import { HeliosEngine } from '../src/scene/helios-engine';
import { parseHomeModel } from '../src/scene/home-model/format';
import { homeDome } from '../src/scene/home-model/dome';
import { boundsOf, centredAnchor, fittedZoom, fullTurn, outermostPoints, type Area } from '../src/scene/home-model/framing';
import { placeHomeModel } from '../src/scene/home-model/place';
import { pinnedCluster, sunChipCentre } from '../src/scene/hud-layout';
import { SceneCamera } from '../src/scene/projection';

const HOUSE = placeHomeModel(
    parseHomeModel(JSON.parse(readFileSync(new URL('./fixtures/sample-house.json', import.meta.url), 'utf8'))),
    { rotationDeg: 0, eastM: 0, northM: 0 },
);
const BASE_PX  = 3.4;
const PITCH    = 60;
const BEARINGS = [40, 130, 220, 310];
const SIZES    = [[296, 440], [360, 440], [500, 464], [700, 440]] as const;
const LATITUDE = 12;
const areaOf   = (width: number, height: number): Area => ({ left: 0, top: 102, right: width, bottom: height - 36 });

function camera(bearing: number, zoom: number, [width, height]: readonly [number, number]): SceneCamera
{
    const cam = new SceneCamera();
    cam.zoom = zoom;
    cam.pxPerMetre = BASE_PX * zoom;
    cam.setPose(bearing, PITCH);
    cam.setViewport(width, height);
    return cam;
}

describe('the outline of a model on screen', () =>
{
    it('keeps the corners that matter and drops the rest', () =>
    {
        const kept = outermostPoints([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [2, 2, 0], [2, 0, 0], [1, 1, 3]]);
        expect(kept).toHaveLength(5);
        expect(kept).not.toContainEqual([2, 2, 0]);
        expect(kept).toContainEqual([1, 1, 3]);
    });
});

describe('scene-zoom: fit', () =>
{
    it('is read next to the fixed levels, and is 1 for anything that cannot fit', () =>
    {
        expect(sceneZoomFits({ 'scene-zoom': 'fit' } as any)).toBe(true);
        expect(sceneZoom({ 'scene-zoom': 'fit' } as any)).toBe(1);
        expect([undefined, {}, { 'scene-zoom': 4 }, { 'scene-zoom': '4' }].some((c) => sceneZoomFits(c as any))).toBe(false);
    });

    it.each(SIZES)('fills the free area of a %i x %i card, margins kept at every bearing', (...size) =>
    {
        const free  = areaOf(...size);
        const zoom  = fittedZoom(HOUSE.extent, free, PITCH, BASE_PX);
        const share = fullTurn(PITCH, BASE_PX * zoom).map((cam) =>
        {
            const box = boundsOf(cam, HOUSE.extent);
            return Math.max((box.right - box.left) / (free.right - free.left), (box.bottom - box.top) / (free.bottom - free.top));
        });
        expect(Math.max(...share)).toBeLessThanOrEqual(0.84);
        expect(Math.max(...share)).toBeGreaterThan(0.83);
    });

    it('takes in-between values and grows with the card', () =>
    {
        const [phone, desktop] = [SIZES[0], SIZES[2]].map((s) => fittedZoom(HOUSE.extent, areaOf(...s), PITCH, BASE_PX));
        expect(Number.isInteger(phone * 2)).toBe(false);
        expect(desktop).toBeGreaterThan(phone);
    });
});

describe('centring the house', () =>
{
    it.each([1, 2.7, 4])('puts its bounds in the middle of the free area at %dx', (zoom) => BEARINGS.forEach((bearing) =>
    {
        const free = areaOf(296, 440);
        const cam  = camera(bearing, zoom, [296, 440]);
        const { x, y } = centredAnchor(cam, HOUSE.extent, free);
        cam.centreX = x;
        cam.centreY = y;
        const points = HOUSE.extent.map(([e, n, u]) => cam.project3(e, n, u));
        const middle = (vs: number[]): number => (Math.min(...vs) + Math.max(...vs)) / 2;
        expect(middle(points.map((p) => p.x))).toBeCloseTo(148, 6);
        expect(middle(points.map((p) => p.y))).toBeCloseTo((free.top + free.bottom) / 2, 6);
    }));
});

describe('the sky dome of a home model', () =>
{
    const fitted = (size: readonly [number, number], bearing: number): { cam: SceneCamera; free: Area; card: Area } =>
    {
        const free = areaOf(...size);
        const cam  = camera(bearing, fittedZoom(HOUSE.extent, free, PITCH, BASE_PX), size);
        return { cam, free, card: { left: 0, top: 0, right: size[0], bottom: size[1] } };
    };

    it.each(SIZES)('stands on the roof and stays on a %i x %i card at every bearing', (...size) =>
    {
        const domes = BEARINGS.map((bearing) =>
        {
            const { cam, free, card } = fitted(size, bearing);
            const dome   = homeDome(cam, 0.2, HOUSE, free, card);
            const anchor = centredAnchor(cam, HOUSE.extent, free);
            const radius = SUN_ARC_RADIUS_M * dome.scale;
            Array.from({ length: 72 }, (_, i) => i * 5 * DEG).forEach((azimuth) => [0, 20, 40, 60, 80].forEach((altitude) =>
            {
                const p = cam.project3(
                    radius * Math.cos(altitude * DEG) * Math.sin(azimuth),
                    radius * Math.cos(altitude * DEG) * Math.cos(azimuth),
                    dome.baseM + radius * Math.sin(altitude * DEG),
                );
                const x = p.x - cam.centreX + anchor.x;
                const y = p.y - cam.centreY + anchor.y;
                expect(x > 8 && x < size[0] - 8 && y > 8 && y < size[1] - 8).toBe(true);
            }));
            return dome;
        });
        expect(domes[0].baseM).toBe(HOUSE.height);
        expect(new Set(domes.map((d) => d.scale.toFixed(6))).size).toBe(1);
    });

    it('goes around the house when the card has the room', () =>
    {
        const size = [1200, 1200] as const;
        const dome = homeDome(camera(40, 2, size), 0.05, HOUSE, areaOf(...size), { left: 0, top: 0, right: 1200, bottom: 1200 });
        expect(SUN_ARC_RADIUS_M * dome.scale).toBeGreaterThan(Math.max(...HOUSE.footprint.map(([e, n]) => Math.hypot(e, n))));
    });
});

describe('the chips around a home model', () =>
{
    it('start 16 px from the top and end above the house, whichever rows are shown', () =>
    {
        const top = (rows: Parameters<typeof pinnedCluster>[0]): number =>
            pinnedCluster(rows, 60).homeY - (rows.pv ? 60 : rows.side ? 30 : 0) - 13;
        expect(top({ pv: true, side: true, groups: 0 })).toBe(16);
        expect(top({ pv: false, side: true, groups: 0 })).toBe(16);
        expect(top({ pv: false, side: false, groups: 0 })).toBe(16);
        expect([0, 1, 2, 3, 4].map((groups) => pinnedCluster({ pv: true, side: true, groups }, 60).bottom)).toEqual([102, 162, 132, 162, 162]);
    });

    it('never get covered by the chip of the sun', () =>
    {
        const card  = { left: 0, top: 0, right: 296, bottom: 404 };
        const taken = [{ x: 148, y: 29 }, { x: 64, y: 59 }, { x: 232, y: 59 }, { x: 148, y: 89 }];
        Array.from({ length: 14 }, (_, i) => i * 22).forEach((x) => Array.from({ length: 16 }, (_, j) => j * 24).forEach((y) =>
        {
            const at = sunChipCentre({ x, y }, taken, card);
            expect(taken.every((c) => Math.abs(c.x - at.x) >= 106 || Math.abs(c.y - at.y) >= 26)).toBe(true);
            expect(at.x >= 53 && at.x <= 243 && at.y >= 13 && at.y <= 391).toBe(true);
        }));
    });

    it('sits above the sun when nothing is in the way', () =>
    {
        expect(sunChipCentre({ x: 148, y: 250 }, [], { left: 0, top: 0, right: 296, bottom: 404 })).toEqual({ x: 148, y: 215 });
    });

    const NO_ENERGY = {
        solarStatEnergyFroms: [], gridStatEnergyFroms: [], gridStatEnergyTos: [],
        batteryStatEnergyFroms: [], batteryStatEnergyTos: [], devices: [],
    };
    const host = (config: object, boxes: Record<string, object>): any => ({
        config, _energyDefaults: NO_ENERGY, _energyDefaultsLoaded: true,
        shadowRoot: { querySelector: (selector: string) => boxes[selector] ?? null },
    });
    const chips = { offsetTop: 293, offsetHeight: 26, childElementCount: 2 };

    it('leave the house the space above the bottom chips and the timeline', () =>
    {
        const boxes = { '#map-container': { clientHeight: 440 }, '.helios-corner-chips': chips, '.time-bar': { offsetTop: 328 } };
        expect(sceneChrome(host({}, boxes))).toMatchObject({ chipsTop: 293, floor: 328, rows: { pv: false, side: false, groups: 0 } });
    });

    it('keep a place for a weather chip that has no reading yet, and none for hidden ones', () =>
    {
        const boxes = { '#map-container': { clientHeight: 440 }, '.helios-corner-chips': { offsetTop: 428, offsetHeight: 0, childElementCount: 0 } };
        expect(sceneChrome(host({}, boxes)).chipsTop).toBe(402);
        expect(sceneChrome(host({ 'show-temperature': false, 'show-humidity': false }, boxes)).chipsTop).toBe(440);
    });
});

describe('the day curve over a home model', () =>
{
    it('stands on the raised plane, and on the ground without one', () =>
    {
        const cam   = camera(40, 2, [500, 464]);
        const curve = {
            strands: [{ values: [2, 4, 6, 4], predicted: [false, false, false, false], peak: 6, colour: '#ff9800' }], sunSlot: 2, sweep: 1, radiusM: 20,
            base: [0, 90, 180, 270].map((a) => ({ e: Math.sin(a * DEG), n: Math.cos(a * DEG) })),
        } as DayCurveData;
        const sun   = { altitude: 30, azimuth: 180 };
        const flat  = JSON.stringify(renderDayCurve(cam, curve, sun));
        expect(JSON.stringify(renderDayCurve(cam, { ...curve, baseM: 0 }, sun))).toBe(flat);
        expect(JSON.stringify(renderDayCurve(cam, { ...curve, baseM: 6 }, sun))).not.toBe(flat);
    });
});

describe('the sky drawn by the engine', () =>
{
    beforeAll(() => vi.stubEnv('TZ', 'UTC'));
    afterAll(() => vi.unstubAllEnvs());

    const PROFILE = { step: 10, alt: Array.from({ length: 36 }, () => 5) };

    function engine(model: boolean, cfg: object = {}, size: readonly [number, number] = [296, 440]): any
    {
        const cam    = camera(40, sceneZoom(cfg as any), size);
        const zoomTo = (zoom: number): void =>
        {
            cam.zoom = zoom;
            cam.pxPerMetre = BASE_PX * zoom;
        };
        const eng = Object.assign(Object.create(HeliosEngine.prototype), {
            cfg: { 'camera-pitch-deg': PITCH, ...cfg }, homeLat: LATITUDE, homeLon: 0, _homeFraming: null,
            _cachedCanvasCssW: size[0], _cachedCanvasCssH: size[1], _horizonLineVisible: true, _horizonProfile: null,
            _readStoredPose: () => null,
            _sensorIrradianceAt: () => null,
            _renderer: { camera: cam, homeHeightScale: 1, setZoom: zoomTo },
            _buildingsData: [{ isHome: true, height: HOUSE.height, footprint: HOUSE.footprint, centerX: 0, centerY: 0, model: model ? HOUSE : undefined }],
        });
        eng._frameHomeModel();
        return eng;
    }
    const at = (day: string, time: string): Date => new Date(`${day}T${time}:00Z`);

    it.each(['2026-06-21', '2026-12-21'])('keeps the path over the roof and on the card on %s', (day) => SIZES.forEach((size) =>
    {
        const eng    = engine(true, { 'scene-zoom': 'fit' }, size);
        const scene = eng.projectSunScene(at(day, '12:00'));
        const up    = scene.arc.filter((p: any) => !p.belowHorizon);
        const cam   = eng._renderer.camera as SceneCamera;
        const roof  = cam.project3(0, 0, HOUSE.height).y;
        expect(eng._skyDome().baseM).toBe(HOUSE.height);
        expect(scene.sun.y).toBeLessThan(roof);
        expect(up.every((p: any) => p.x > 0 && p.x < size[0] && p.y > 0 && p.y < size[1])).toBe(true);
    }));

    it('moves everything on the dome together', () =>
    {
        const eng    = engine(true, { 'scene-zoom': 4 });
        const when  = at('2026-06-21', '09:00');
        eng._horizonProfile = PROFILE;
        const all   = (): any[] =>
        {
            const sun  = eng.projectSunScene(when);
            const moon = eng.projectMoonScene(when);
            return [sun.sun, sun.arc[40], sun.sunrise, sun.sunset, sun.ridge[0], sun.centre, moon.moon, moon.arc[40]];
        };
        const raised = all();
        const dome   = eng._skyDome();
        eng._skyDome  = () => ({ ...dome, baseM: 0 });
        const lift   = HOUSE.height * BASE_PX * 4 * Math.sin(PITCH * DEG);
        all().forEach((low, i) => expect((low.y - raised[i].y) / lift).toBeGreaterThan(0.8));
    });

    it('reports when the sun is below the horizon', () =>
    {
        const eng = engine(true);
        expect(eng.projectSunScene(at('2026-06-21', '22:00')).sun.belowHorizon).toBe(true);
        expect(eng.projectSunScene(at('2026-06-21', '12:00')).sun.belowHorizon).toBe(false);
    });

    it('leaves the camera, the dome and the chips alone without a model', () =>
    {
        const eng  = engine(false, { 'scene-zoom': 'fit' });
        const cam = eng._renderer.camera;
        expect([cam.centreX, cam.centreY, cam.zoom]).toEqual([148, 220, 1]);
        expect(eng._skyDome()).toEqual({ scale: eng._sunArcScale(), baseM: 0 });
        expect(eng.homeSceneBox()).toBeNull();
        expect(eng.projectHomeLabelLayout()).toMatchObject({ home: { x: 148, y: 192 }, pvLabel: { x: 148, y: 132 }, roof: null });
    });

    it('pins the chips over a model and ends their line on the roof', () =>
    {
        const layout = engine(true, { 'scene-zoom': 'fit' }).projectHomeLabelLayout();
        expect(layout).toMatchObject({ home: { x: 148, y: 89 }, pvLabel: { x: 148, y: 29 } });
        expect(layout.roof.y).toBeGreaterThan(102);
    });
});
