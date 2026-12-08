import { MoreHorizontal } from 'lucide-react';
import type { RibbonGroup } from '@/commands';

/**
 * How long a ribbon group stays expanded on a narrow desktop ribbon (RibbonGroup.priority): higher stays longer, and
 * groups fold into their dropdown lowest first (equal priorities right to left). Its own module so the workspaces'
 * command files can use it without a runtime import of '@/commands' (which imports them).
 */
export const KEEP = 100, HIGH = 80, MID = 60, LOW = 40;

export { SEP } from './ribbonMenus';

/**
 * The tool set's rarely used commands, behind one "More" button at the ribbon's end (always folded on the desktop; on
 * the phone its dropdowns are laid out like any group's). Everything in it is in the command palette too.
 */
export const moreGroup = (items: RibbonGroup['items'], extra: Partial<RibbonGroup> = {}): RibbonGroup => ({ title: 'More', compact: true, icon: MoreHorizontal, priority: 0, ...extra, items });
