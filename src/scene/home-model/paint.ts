import { DEG, PERSPECTIVE, SHADOW_FADE_DEG } from '../../core/config/constants';
import { buildingColor, gradeColor, tintedRgba } from '../../core/render-kit/colors';
import { hexByte, mixHex } from '../../core/render-kit/hex';
import { cardClipRect, clipPolygon, clipSegment, pointsAttr, type Point } from '../../core/render-kit/geometry';
import type { SceneShape } from '../buildings';
import { groundTint } from '../ground-render';
import type { SceneCamera } from '../projection';
import { dot, walkBsp, type ModelDetail, type ModelFace, type Vec3 } from './bsp';
import type { Paint, PlacedHomeModel } from './place';

export interface ModelLight
{
    sunAzimuth:  number;
    sunAltitude: number;
    //Weather grade, same order of operations as the rest of the scene: grade, shade, then altitude tint.
    saturate:    number;
    brightness:  number;
}

//Below this a detail is noise that still costs a shape.
const MIN_DETAIL_PX = 1.5;
//Faces under the sky get more of its diffuse light than walls, undersides get the least.
const SHADE_UP   = 0.2;
const SHADE_WALL = 0.33;
const SHADE_DOWN = 0.48;
const SHADE_LIT  = 0.02;
//Share of that shading left at night, when no side of the house is brighter than another.
const NIGHT_SHADE = 0.5;
//A model squashed flat by the rise animation has no height left to order faces by.
const MIN_GROWTH = 1e-3;

//The camera's own position in local metres: project3 run backwards from the point it looks out of.
export function eyePosition(cam: SceneCamera): Vec3
{
    const tilt    = cam.tiltDeg * DEG;
    const bearing = cam.bearingDeg * DEG;
    const reach   = PERSPECTIVE / cam.pxPerMetre;
    return [
        reach * Math.sin(tilt) * Math.sin(bearing),
        -reach * Math.sin(tilt) * Math.cos(bearing),
        reach * Math.cos(tilt),
    ];
}

//Below the horizon the house takes the ground's tint: the plain home block is dimmed much further, down to a
//silhouette, which hides everything a detailed model is made of.
export function homeTint(hex: string, altitude: number, opacity: number): string
{
    if (altitude >= 6)
    {
        return tintedRgba(hex, altitude, opacity);
    }
    const tint = altitude < 0
        ? groundTint(hex, altitude)
        : mixHex(groundTint(hex, 0), buildingColor(hex, 6), altitude / 6);
    return `rgba(${hexByte(tint, 1)},${hexByte(tint, 3)},${hexByte(tint, 5)},${opacity})`;
}

function paintColor({ material, normal }: Paint, light: ModelLight, toSun: Vec3, sunFade: number): string
{
    const base  = gradeColor(material.color, light.saturate, light.brightness);
    const up    = normal[2];
    const shade = SHADE_WALL + (up > 0 ? (SHADE_UP - SHADE_WALL) * up : (SHADE_WALL - SHADE_DOWN) * up);
    const night = 1 - (1 - NIGHT_SHADE) * Math.max(0, Math.min(1, -light.sunAltitude / 8));
    const lit   = material.shaded ? 0 : Math.max(0, dot(normal, toSun)) * sunFade;
    return homeTint(mixHex(base, '#000000', shade * night + (SHADE_LIT - shade) * lit), light.sunAltitude, material.opacity);
}

const _colors = new WeakMap<PlacedHomeModel, { key: string; colors: string[] }>();

//Colours change with the sun and the weather, never with the camera, so a rotation reuses them.
function paintColors(model: PlacedHomeModel, light: ModelLight): string[]
{
    const key    = `${light.sunAzimuth.toFixed(1)}|${light.sunAltitude.toFixed(1)}|${light.saturate}|${light.brightness}`;
    const cached = _colors.get(model);
    if (cached?.key === key)
    {
        return cached.colors;
    }
    const alt     = light.sunAltitude * DEG;
    const az      = light.sunAzimuth * DEG;
    const toSun: Vec3 = [Math.cos(alt) * Math.sin(az), Math.cos(alt) * Math.cos(az), Math.sin(alt)];
    const sunFade = Math.max(0, Math.min(1, light.sunAltitude / SHADOW_FADE_DEG));
    const colors  = model.paints.map((p) => paintColor(p, light, toSun, sunFade));
    _colors.set(model, { key, colors });
    return colors;
}

const ringPath = (ring: Point[]): string =>
    `${ring.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('')}Z`;

export function renderHomeModel(cam: SceneCamera, model: PlacedHomeModel, light: ModelLight, growth: number): SceneShape[]
{
    const g       = Math.max(MIN_GROWTH, growth);
    const colors  = paintColors(model, light);
    const bounds  = cardClipRect(cam.width, cam.height);
    const project = (p: Vec3): Point => cam.project(p[0], p[1], p[2] * g);
    const [east, north, up] = eyePosition(cam);
    const shapes: SceneShape[] = [];

    const drawDetail = (d: ModelDetail): void =>
    {
        if (d.sizeM * cam.pxPerMetre < MIN_DETAIL_PX)
        {
            return;
        }
        const color = colors[d.paint];
        const fills = d.polys
            .map((poly) => clipPolygon(poly.map(project), bounds))
            .filter((ring) => ring.length >= 3);
        if (fills.length > 0)
        {
            shapes.push({ tag: 'path', geom: fills.map(ringPath).join(''), fill: color, stroke: 'none', strokeWidth: '0' });
        }
        const lines = d.lines.flatMap(([a, b]) =>
        {
            const kept = clipSegment(project(a), project(b), bounds);
            return kept ? [`M${kept[0].map((v) => v.toFixed(1)).join()}L${kept[1].map((v) => v.toFixed(1)).join()}`] : [];
        });
        if (lines.length > 0)
        {
            shapes.push({
                tag: 'path', geom: lines.join(''), fill: 'none', stroke: color,
                strokeWidth: Math.max(0.4, d.widthM * cam.pxPerMetre).toFixed(2),
            });
        }
    };

    const drawFace = (face: ModelFace): void =>
    {
        const ring = clipPolygon(face.points.map(project), bounds);
        if (ring.length < 3)
        {
            return;
        }
        const color  = colors[face.paint];
        //Faces the tree cut in two meet along an antialiased edge that would show the ground through it. A hairline
        //of the same colour closes it; on a translucent face it would double up into a visible outline instead.
        const opaque = model.paints[face.paint].material.opacity === 1;
        shapes.push({
            tag: 'polygon', geom: pointsAttr(ring), fill: color,
            stroke: opaque ? color : 'none', strokeWidth: opaque ? '0.6' : '0',
        });
        face.details.forEach(drawDetail);
    };

    //Squashing the model is the same as raising the eye over the unsquashed one, so one tree serves the animation.
    walkBsp(model.bsp, [east, north, up / g], drawFace);
    return shapes;
}
