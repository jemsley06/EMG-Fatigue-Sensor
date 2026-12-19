// Hands a just-finished live recording to the Analyze page without re-parsing a CSV.
export type PendingRecording = {
  raw: Uint16Array;
  tUs: Float64Array;
  fs: number;
  name: string;
  muscle: string;
  notes: string;
};

let pending: PendingRecording | null = null;

export function setPending(p: PendingRecording) {
  pending = p;
}

export function takePending(): PendingRecording | null {
  const p = pending;
  pending = null;
  return p;
}
