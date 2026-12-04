/**
 * The top-left CAD SI lockup is a link to the site root only on the hosted site,
 * where "/" is the app's base URL. The desktop app must not navigate to "/".
 */
export const brandHomeHref = (hosted: boolean): '/' | null => (hosted ? '/' : null);
