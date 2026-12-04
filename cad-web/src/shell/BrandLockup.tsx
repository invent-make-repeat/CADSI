import { isHostedWorkspace } from '@/hosted';
import mark from '@/steve/mark.svg';
import phone from '@/phone/Phone.module.css';
import { brandHomeHref } from './brandHome';
import styles from './TopBar.module.css';

/**
 * The CAD SI mark and wordmark in the app chrome. Hosted, both are one link to "/".
 * On the desktop app the same lockup is not a link. The compact form (phone top bar)
 * is shown only when hosted, so the phone chrome stays as it is in the local app.
 */
export default function BrandLockup({ compact = false }: { compact?: boolean }) {
  const href = brandHomeHref(isHostedWorkspace());
  if (compact && !href) return null;
  const className = compact ? phone.brand : styles.brand;
  const wordmarkClass = compact ? phone.wordmark : styles.wordmark;
  const inner = (
    <>
      <img src={mark} alt="" />
      <span className={wordmarkClass} id="wordmark">CAD SI</span>
    </>
  );
  if (href) return <a className={className} href={href} aria-label="CAD SI home">{inner}</a>;
  return <div className={className}>{inner}</div>;
}
