import type { HeliosConfig } from '../core/config/helios-config';
import { chipVisible, groupChipVisible, showHumidity, showTemperature } from '../core/config/helios-config';
import { activeGroups } from '../data/sources/device-consumption';
import type { EnergyDefaults } from '../data/sources/energy-prefs';
import type { SceneChrome } from '../scene/hud-layout';

interface ChromeHost
{
    readonly config:        HeliosConfig | undefined;
    readonly shadowRoot:    ShadowRoot | null;
    _energyDefaults:        EnergyDefaults;
    _energyDefaultsLoaded:  boolean;
}

const CHIP_HEIGHT_PX = 26;

//What the card lays around the scene. It follows what is configured rather than what has a reading just now: the
//house must not move when a chip comes or goes with its data, the timeline scrub or an open day curve.
export function sceneChrome(host: ChromeHost): SceneChrome
{
    const { config: cfg, _energyDefaults: energy, _energyDefaultsLoaded: loaded, shadowRoot } = host;
    const find   = (selector: string): HTMLElement | null => shadowRoot?.querySelector<HTMLElement>(selector) ?? null;
    const height = find('#map-container')?.clientHeight ?? 0;
    const floor  = (find('.time-bar') ?? find('.tb-band'))?.offsetTop ?? height;
    const chips  = find('.helios-corner-chips');
    const end    = chips ? chips.offsetTop + chips.offsetHeight : floor;
    const filled = (chips?.childElementCount ?? 0) > 0;
    const waits  = showTemperature(cfg) || showHumidity(cfg);
    const has    = (ids: unknown[]): boolean => !loaded || ids.length > 0;
    return {
        rows: {
            pv:     chipVisible(cfg, 'chip-production-visible') && has(energy.solarStatEnergyFroms),
            side:   (chipVisible(cfg, 'chip-grid-visible') && has([...energy.gridStatEnergyFroms, ...energy.gridStatEnergyTos]))
                || (chipVisible(cfg, 'chip-battery-visible') && has([...energy.batteryStatEnergyFroms, ...energy.batteryStatEnergyTos])),
            groups: activeGroups(cfg, energy).filter((g) => groupChipVisible(cfg, g)).length,
        },
        chipsTop: filled ? chips!.offsetTop : waits ? end - CHIP_HEIGHT_PX : floor,
        floor,
    };
}
