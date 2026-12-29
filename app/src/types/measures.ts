export interface FlexibleTableHeaders {
  column?: string[];
  row?: string[];
}

export interface FlexibleTable {
  // Flexible field names - backend may use different field names
  data_name?: string;
  table_name?: string;
  title?: string;
  instrument?: string;
  subscale?: string;
  scoreType?: string;
  value?: string | number;
  genericBand?: string;
  headers: FlexibleTableHeaders;
  data?: string[][];
  measures?: any[];
  orientation: 'columns' | 'rows' | 'mixed';
  page: number;
  confidence: number;
  excludeFromRAG?: boolean;
}

export interface MeasuresResult {
  rows: FlexibleTable[];
  computedAt: string;
  partial?: boolean;
}
