// pdf-parse ships no types. This covers the one call the API makes (src/google-drive.js).
declare module "pdf-parse" {
  function pdfParse(data: Buffer, options?: { max?: number }): Promise<{ text: string; numpages: number }>;
  export default pdfParse;
}
