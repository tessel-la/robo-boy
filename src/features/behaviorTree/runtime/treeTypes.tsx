import React from 'react';
import type { IconType } from 'react-icons';
import { TbBrandCpp, TbBrandPython, TbCode, TbDeviceGamepad } from 'react-icons/tb';
import type { BehaviorTree } from '../types';
import type { TreeRuntimeId } from './types';
import { treeFormats } from './xml';

/** Every kind of tree the panel opens: robo-boy's own JSON trees and the native XML formats. */
export type TreeType = 'json' | TreeRuntimeId;

const icons: Record<TreeType, IconType> = { json: TbDeviceGamepad, btcpp: TbBrandCpp, py_trees: TbBrandPython };

export const treeTypes: ReadonlyArray<{ id: TreeType; label: string }> = [
  { id: 'json', label: 'robo-boy' },
  ...treeFormats.map(({ id, label }) => ({ id, label })),
];

/** Null while an XML document uses only syntax that both native formats share. */
export const treeTypeOf = (tree: BehaviorTree): TreeType | null =>
  tree.nativeDocument ? tree.nativeDocument.runtime : 'json';

/** The one mark that tells tree types apart, wherever a tree is listed. */
export function TreeTypeIcon({ type }: { type: TreeType | null }) {
  const Icon = type ? icons[type] : TbCode;
  const label = treeTypes.find(item => item.id === type)?.label ?? 'XML';
  return (
    <span className="bt-type-icon" role="img" aria-label={label} title={label}>
      <Icon aria-hidden="true" />
    </span>
  );
}

/** Switches between the last tree of each type. With one type there is nothing to choose. */
export function TreeTypePicker({
  types,
  value,
  disabled,
  onChange,
}: {
  types: ReadonlyArray<{ id: TreeType; label: string }>;
  value: TreeType | null;
  disabled: boolean;
  onChange: (type: TreeType) => void;
}) {
  if (types.length < 2 && types[0]?.id === value) return null;
  return (
    <div className="bt-type-picker" role="group" aria-label="Tree type">
      {types.map(({ id, label }) => {
        const Icon = icons[id];
        return (
          <button
            key={id}
            type="button"
            aria-label={label}
            aria-pressed={value === id}
            title={label}
            disabled={disabled}
            onClick={() => onChange(id)}
          >
            <Icon aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
