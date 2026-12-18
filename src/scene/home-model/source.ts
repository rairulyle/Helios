import { warnOnce } from '../../data/log';
import { parseHomeModel, type HomeModel } from './format';
import { placeHomeModel } from './place';

const FETCH_TIMEOUT_MS = 10_000;

const _models  = new Map<string, HomeModel | null>();
const _pending = new Map<string, Promise<HomeModel | null>>();

async function fetchModel(url: string): Promise<HomeModel | null>
{
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
    try
    {
        //Home Assistant serves /local/ with a month of browser cache: revalidate, or an edited model never shows.
        const res = await fetch(url, { signal: abort.signal, cache: 'no-cache' });
        if (!res.ok)
        {
            throw new Error(`HTTP ${res.status}`);
        }
        const model = parseHomeModel(await res.json());
        //Placing it checks what the parser cannot see field by field, such as points that miss their plane.
        placeHomeModel(model, { rotationDeg: 0, eastM: 0, northM: 0 });
        return model;
    }
    catch (err)
    {
        warnOnce(`home-model:${url}`, `home-model ${url} not used, drawing the mapped building instead: ${(err as Error).message}`);
        return null;
    }
    finally
    {
        clearTimeout(timer);
    }
}

//The model for a URL: undefined while nothing has settled, null once it failed.
export const loadedHomeModel = (url: string): HomeModel | null | undefined => _models.get(url);

//One fetch per URL for the page's lifetime, shared by every card and by the cards the editor rebuilds.
export function loadHomeModel(url: string): Promise<HomeModel | null>
{
    const known = _pending.get(url);
    if (known)
    {
        return known;
    }
    const pending = fetchModel(url).then((model) =>
    {
        _models.set(url, model);
        return model;
    });
    _pending.set(url, pending);
    return pending;
}
