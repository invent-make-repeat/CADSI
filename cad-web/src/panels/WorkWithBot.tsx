/**
 * "Work with a Bot": CAD SI has no built-in chat. Any Bot (an MCP client) works on a cadsi.studio library through the
 * remote MCP server at https://cadsi.studio/mcp, with an agent token the library owner creates in Settings → Agent
 * tokens and pastes into the Bot's connector setup as a bearer header. Shown in the right dock and in Settings, on
 * cadsi.studio and in the desktop app (where it says files must be hosted on cadsi.studio first).
 */
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/ui';
import { copyText } from '@/lib/clipboard';
import { isHostedWorkspace } from '@/hosted';
import { openSettings } from '@/settings/registry';
import styles from './WorkWithBot.module.css';

export const MCP_URL = 'https://cadsi.studio/mcp';
export const STUDIO_URL = 'https://cadsi.studio/';
export const DESKTOP_BOT_NOTE = 'A Bot can only work on files hosted on cadsi.studio. Projects on this machine need to be in a cadsi.studio library first.';
/** Used where the app once streamed a chat answer (for example Explain in the source editor). */
export const BOT_INSTEAD_NOTE = 'CAD SI has no built-in chat. Ask your Bot instead: it connects to your cadsi.studio library over MCP (see Work with a Bot).';

function CopyLine({ value, label, id }: { value: string; label: string; id: string }) {
  const [copied, setCopied] = useState(false);
  return <div className={styles.copyLine}>
    <code className={styles.code} id={id} aria-label={label}>{value}</code>
    <Button size="sm" icon={copied ? <Check size={13} /> : <Copy size={13} />} onClick={() => void copyText(value).then((ok) => { setCopied(ok); if (ok) setTimeout(() => setCopied(false), 1500); })}>{copied ? 'Copied' : 'Copy'}</Button>
  </div>;
}

export default function WorkWithBot({ compact = false }: { compact?: boolean }) {
  const hosted = isHostedWorkspace();
  return <div className={`${styles.guide} ${compact ? styles.compact : ''}`} id="work-with-bot" aria-label="Work with a Bot">
    {compact && <h2 className={styles.title}>Work with a Bot</h2>}
    <p className={styles.lead}>CAD SI doesn't have a built-in chat. Any Bot that supports MCP can work on a cadsi.studio library once you invite it.</p>
    {!hosted && <p className={styles.callout} id="work-with-bot-hosted-only" role="note"><strong>Hosted files only.</strong> {DESKTOP_BOT_NOTE}</p>}

    <h3 className={styles.heading}>MCP server</h3>
    <CopyLine value={MCP_URL} label="MCP server URL" id="work-with-bot-url" />

    <h3 className={styles.heading}>Invite a Bot</h3>
    <ol className={styles.steps}>
      <li>{hosted
        ? <>Open <button type="button" className={styles.link} onClick={() => openSettings('agent-tokens')}>Settings → Agent tokens</button> and create a token named for the Bot. It's shown once, so copy it.</>
        : <>Sign in at <a className={styles.link} href={STUDIO_URL} target="_blank" rel="noreferrer">cadsi.studio</a>, open Settings → Agent tokens and create a token named for the Bot. It's shown once, so copy it.</>}</li>
      <li>In the Bot's connector setup, add a custom MCP connector with the URL above and this header:
        <CopyLine value="Authorization: Bearer <token>" label="Header to add" id="work-with-bot-header" /></li>
      <li>Ask the Bot to list your documents to check the connection.</li>
      <li>To remove a Bot's access, revoke its token in Agent tokens. It stops working right away.</li>
    </ol>

    <h3 className={styles.heading}>What a Bot can do</h3>
    <ul className={styles.list}>
      <li>List the library's files, folders, Parts and Designs</li>
      <li>Read a document's Python source and parameters (params.py)</li>
      <li>Create a Part or Design, or save a new revision. Each save is checked and built on cadsi.studio, taking up to about 90 s, and any problems come back with file and line.</li>
      <li>Read and write the docs next to a Part or Design, and page docs such as a Product's docs</li>
    </ul>

    <h3 className={styles.heading}>Limits</h3>
    <ul className={styles.list}>
      <li>A token reaches only the library of the account that created it, and never anyone else's.</li>
      <li>Updates must name the revision the Bot last read, so it can't overwrite someone's newer edit.</li>
      <li>Up to 200 source files per document, 32 MiB per library file and 1,200 requests an hour per token. Tokens last up to 365 days.</li>
      <li>Exports that take model data off cadsi.studio stay off. A Bot can't delete page docs or empty Trash.</li>
    </ul>
  </div>;
}
