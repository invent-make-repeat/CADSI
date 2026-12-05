/**
 * Hosted CAD SI (cadsi.studio, email-code sign-in) is the one workspace: its documents are the files. The
 * desktop app's "On this machine" / "CAD SI Studio" source switch, and its Studio sign-in, belong to the local app
 * only. The hosted Worker says so on /v1/auth/config (hosted_workspace; cad_server_wait is the older flag it also sets).
 */
let hosted = false;
export const setHostedWorkspace = (enabled: boolean) => { hosted = enabled; };
export const isHostedWorkspace = () => hosted;

/** Shown on cadsi.studio in place of desktop-only Grok and ChatGPT sign-in. */
export const HOSTED_ASSISTANT_NOTE =
  'Grok runs in the CAD SI desktop app. It isn\'t available on cadsi.studio yet.';
