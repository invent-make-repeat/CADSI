/**
 * "Work with a Bot": CAD SI has no built-in chat. Any Bot (an MCP client) works on a cadsi.studio library through the
 * remote MCP server at https://cadsi.studio/mcp. The Bot signs in to CAD SI (MCP OAuth: email code, then an Allow/Deny
 * consent page); a Bot that can't sign in uses an agent token from Settings → Agent tokens as a bearer header. Shown in the right dock and in Settings, on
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
/** The connect instructions, word for word the same on cadsi.studio, in the desktop app and on Settings → Agent tokens. */
export const CONNECT_NOTE = 'Add https://cadsi.studio/mcp as a connector in your Bot; it will ask you to sign in to CAD SI. Bots that can\'t sign in can use an agent token as a bearer header.';
/** The security class rule for Bots, the same words as the MCP server's tool descriptions. */
export const CLASS_NOTE = 'Set the class the owner asks for, and don\'t pick one on its own.';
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
    <p className={styles.lead} id="work-with-bot-connect">{CONNECT_NOTE}</p>
    <ol className={styles.steps}>
      <li>In your Bot, add a custom MCP connector with the URL above.</li>
      <li>The Bot opens a CAD SI sign-in page. Sign in with your email code{hosted ? '' : ' (your cadsi.studio account)'}.</li>
      <li>CAD SI shows which Bot is asking, marked unverified, and where it will send you back. Choose <strong>Allow</strong> to let it read and write your library, or <strong>Deny</strong>.</li>
      <li>Ask the Bot to list your documents to check the connection.</li>
      <li>To remove a Bot's access, open {hosted
        ? <button type="button" className={styles.link} onClick={() => openSettings('agent-tokens')}>Settings → Agent tokens</button>
        : <>Settings → Agent tokens on <a className={styles.link} href={STUDIO_URL} target="_blank" rel="noreferrer">cadsi.studio</a></>} and revoke it under Connected Bots. It stops working right away.</li>
    </ol>

    <h3 className={styles.heading}>Bots that can't sign in</h3>
    <ol className={styles.steps}>
      <li>{hosted
        ? <>Open <button type="button" className={styles.link} onClick={() => openSettings('agent-tokens')}>Settings → Agent tokens</button> and create a token named for the Bot. It's shown once, so copy it.</>
        : <>Sign in at <a className={styles.link} href={STUDIO_URL} target="_blank" rel="noreferrer">cadsi.studio</a>, open Settings → Agent tokens and create a token named for the Bot. It's shown once, so copy it.</>}</li>
      <li>Add the MCP connector with the URL above and this header:
        <CopyLine value="Authorization: Bearer <token>" label="Header to add" id="work-with-bot-header" /></li>
      <li>To remove that Bot's access, revoke its token in Agent tokens. It stops working right away.</li>
    </ol>

    <h3 className={styles.heading}>What a Bot can do</h3>
    <ul className={styles.list}>
      <li>List the library's files, folders, Parts and Designs</li>
      <li>Read a document's Python source and parameters (params.py)</li>
      <li>Create a Part or Design, or save a new revision. Each save is checked and built on cadsi.studio, taking up to about 90 s, and any problems come back with file and line.</li>
      <li>Read and write the docs next to a Part or Design, and page docs such as a Product's docs</li>
      <li id="work-with-bot-class">Set a document's or page doc's security class (public, internal or confidential) when you ask, or when it adds a file. {CLASS_NOTE} Each change is recorded.</li>
    </ul>

    <h3 className={styles.heading}>Limits</h3>
    <ul className={styles.list}>
      <li>A connected Bot or token reaches only the library of the account that allowed it, and never anyone else's.</li>
      <li>Updates must name the revision the Bot last read, so it can't overwrite someone's newer edit.</li>
      <li>Up to 200 source files per document, 32 MiB per library file and 1,200 requests an hour per connection or token. Tokens last up to 365 days; a Bot's sign-in lasts until you revoke it or it goes unused for 30 days.</li>
      <li>A Reviewer's Bot can't change a class, and CAD SI's own class checks still apply (for example, Public needs a share address with no sign-in).</li>
      <li>Exports that take model data off cadsi.studio stay off. A Bot can't delete page docs or empty Trash.</li>
    </ul>
  </div>;
}
