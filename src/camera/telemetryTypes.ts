export interface RomPoint {
  primary: number;
  secondary: number | null;
}

export interface CalibrationProgressState {
  status: 'idle' | 'collecting' | 'done' | 'error';
  collected: number;
  target: number;
  message?: string;
}
