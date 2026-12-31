export const CATALOG_BUILD_ERROR = "Couldn't download that term.";
export const CATALOG_DETAILS_ERROR = "Couldn't read course descriptions.";

export function bannerHttpMessage(status: number): string {
  return status === 429
    ? "Northeastern's registration system is busy. Please try again shortly."
    : `Northeastern's registration system returned an error (HTTP ${status}).`;
}

/** Only accept the public Banner message for this status, even from an older server. */
export function catalogErrorMessage(status: number, message: unknown, fallback: string): string {
  return message === bannerHttpMessage(status) ? message : fallback;
}
