import React, { ReactNode } from 'react';
import { FiArrowLeft, FiX } from 'react-icons/fi';

import './TreePanelChrome.css';

interface TreePanelMenuHeaderProps {
  title: string;
  onClose: () => void;
  closeLabel: string;
  /** The small line above the title: what kind of menu this is, or which part of it is open. */
  kicker?: ReactNode;
  /** Shown when a menu has opened a detail view, to step back to its main view. */
  onBack?: () => void;
  backLabel?: string;
}

/** The header every panel menu opens with: what it controls, and how to close it. */
const TreePanelMenuHeader: React.FC<TreePanelMenuHeaderProps> = ({
  title,
  onClose,
  closeLabel,
  kicker = 'Panel controls',
  onBack,
  backLabel = 'Back',
}) => (
  <header className="tree-panel-menu-header">
    {onBack && (
      <button type="button" className="ui-close" onClick={onBack} aria-label={backLabel}>
        <FiArrowLeft aria-hidden="true" />
      </button>
    )}
    <div className="tree-panel-menu-heading">
      <span className="tree-panel-menu-kicker">{kicker}</span>
      <h3 title={title}>{title}</h3>
    </div>
    <button type="button" className="ui-close" onClick={onClose} aria-label={closeLabel}>
      <FiX aria-hidden="true" />
    </button>
  </header>
);

export default TreePanelMenuHeader;
