/**
 * Hosted CAD SI (cadsi.studio, Cloudflare Access sign-in) is the one workspace: its documents are the files. The
 * desktop app's "On this machine" / "CAD SI Studio" source switch, and its Studio sign-in, belong to the local app
 * only. The hosted Worker says so on /v1/auth/config (hosted_workspace; cad_server_wait is the older flag it also sets).
 */
let hosted = false;
export const setHostedWorkspace = (enabled: boolean) => { hosted = enabled; };
export const isHostedWorkspace = () => hosted;
