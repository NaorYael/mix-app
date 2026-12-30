export type ConversionStatus =
  | 'pending'
  | 'converting'
  | 'completed'
  | 'failed';

export interface ConversionItem {
  id: string;
  file: File;
  originalName: string;
  outputName: string;
  status: ConversionStatus;
  progress: number;
  error: string | null;
  outputBlob: Blob | null;
  size: number;
}
