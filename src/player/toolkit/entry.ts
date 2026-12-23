import { COLOUR_TOKEN_NAMES } from "../../core/theme-tokens";
import { chartApi } from "./chart";
import { draw } from "./draw";
import { icon } from "./icons";
import { ICON_NAMES } from "./icon-names.generated";
import { roughApi } from "./rough";

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key]);
  }
  return value;
}

const akici = Object.freeze({
  rough: Object.freeze(roughApi),
  draw,
  icon,
  chart: Object.freeze(chartApi),
  icons: deepFreeze([...ICON_NAMES]),
  tokens: deepFreeze([...COLOUR_TOKEN_NAMES]),
});

Object.defineProperty(window, "akici", { value: akici, configurable: false, writable: false });
