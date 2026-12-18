import type { Point } from '../../core/render-kit/geometry';
import type { Building, ShadowCaster } from '../buildings';
import { placeHomeModel, type Placement } from './place';
import { loadedHomeModel } from './source';

export interface HomeModelSource extends Placement
{
    url: string;
}

function centroid(ring: Point[]): { centerX: number; centerY: number }
{
    const [x, y] = ring.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1]], [0, 0]);
    return { centerX: x / ring.length, centerY: y / ring.length };
}

let _placed: { key: string; home: Building } | null = null;

//The configured model as the scene's home. Undefined while its file is loading, null when it cannot be used.
export function homeModelBuilding(source: HomeModelSource): Building | null | undefined
{
    const model = loadedHomeModel(source.url);
    if (!model)
    {
        return model;
    }
    //Every edit in the card editor asks again; only a moved or turned house is worth rebuilding its tree for.
    const key = `${source.url}|${source.rotationDeg}|${source.eastM}|${source.northM}`;
    if (_placed?.key !== key)
    {
        const placed = placeHomeModel(model, source);
        const { footprint, height } = placed;
        _placed = { key, home: { footprint, height, isHome: true, ...centroid(footprint), model: placed } };
    }
    return _placed.home;
}

//What casts shade: the buildings themselves, with a model replaced by its simplified volumes.
export function shadowCasters(buildings: Building[]): ShadowCaster[]
{
    return buildings.some((b) => b.model)
        ? buildings.flatMap((b): ShadowCaster[] => b.model?.volumes.map((v) => ({ ...v, ...centroid(v.footprint) })) ?? [b])
        : buildings;
}
