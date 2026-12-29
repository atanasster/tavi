/** The credential that holds a PDF's user password: `pdf.` and its whole sha256, so no other document opens with it. */
export const pdfPasswordRef = (sha256: string): string => `pdf.${sha256}`;

export const isPdfPassword = (reference: string): boolean => /^pdf\.[0-9a-f]{64}$/u.test(reference);
