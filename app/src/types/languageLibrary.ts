export interface LanguageLibraryItem {
  id: string;
  fileName: string;
  description: string;
  useWith: 'All Templates' | string[]; // 'All Templates' or array of specific template keys
  filePath: string; // Path to the stored file
  fileSize: number;
  fileType: string;
  uploadedAt: Date;
  lastModified: Date;
  tags?: string[]; // Optional tags for categorization
  isPublic?: boolean; // Whether this item is available to all users
}

export interface LanguageLibraryUploadOptions {
  description: string;
  useWith: 'All Templates' | string[];
  tags?: string[];
  isPublic?: boolean;
}

export interface LanguageLibraryFilter {
  search?: string;
  template?: string;
  tags?: string[];
  useWith?: 'All Templates' | string[];
}
