import type { Clock } from "../../core/ports";

export type Sleeper = Pick<Clock, "sleep">;
