// Every map is a flat, top-down map: no tilting into 3D (right-drag, Ctrl-drag or a two-finger drag
// used to pitch it). Rotation stays, with the compass to put north back up.
export const FLAT_MAP = { maxPitch: 0, pitchWithRotate: false, touchPitch: false } as const;
