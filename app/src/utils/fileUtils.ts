/**
 * Extracts just the filename and extension from a full file path
 * @param fullPath The full file path (e.g., "C:\Users\name\Documents\report.pdf")
 * @returns Just the filename with extension (e.g., "report.pdf")
 */
export function getShortFileName(fullPath: string): string {
  if (!fullPath) return '';
  
  // Handle both forward and backward slashes
  const lastSlash = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  
  if (lastSlash === -1) {
    // No path separators found, return as is
    return fullPath;
  }
  
  // Return everything after the last slash
  return fullPath.substring(lastSlash + 1);
}

/**
 * Gets the file extension from a filename or path
 * @param filename The filename or path
 * @returns The file extension without the dot (e.g., "pdf", "docx")
 */
export function getFileExtension(filename: string): string {
  if (!filename) return '';
  
  const shortName = getShortFileName(filename);
  const lastDot = shortName.lastIndexOf('.');
  
  if (lastDot === -1) {
    return '';
  }
  
  return shortName.substring(lastDot + 1).toLowerCase();
}

/**
 * Gets the filename without extension
 * @param filename The filename or path
 * @returns The filename without extension (e.g., "report" from "report.pdf")
 */
export function getFileNameWithoutExtension(filename: string): string {
  if (!filename) return '';
  
  const shortName = getShortFileName(filename);
  const lastDot = shortName.lastIndexOf('.');
  
  if (lastDot === -1) {
    return shortName;
  }
  
  return shortName.substring(0, lastDot);
}
