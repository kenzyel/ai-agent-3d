export interface MixamoIdleClipDef {
  id: number;
  key: string;
  label: string;
  url: string;
  minSec: number;
  maxSec: number;
  floatLift?: number;
  happyWeight?: number;
  sleepyBlink?: number;
}

// Built-in idle clips intentionally empty: users add their own `.vrma` idle clips in Settings -> 02 Avatar & Gerak.
export const MIXAMO_IDLE_CLIPS: readonly MixamoIdleClipDef[] = [] as const;
