import React, { useEffect, useRef, useState } from 'react';
import { FiBookOpen, FiFolder, FiPlus } from 'react-icons/fi';
import { BehaviorTree } from '../types';
import { TreeType, TreeTypeIcon, treeTypeOf } from '../runtime/treeTypes';
import { exampleFiles, localRepositoryFiles, RepositoryTreeFile } from './treeRepository';

const MAX_SHOWN = 100;

export default function TreeRepositoryBrowser({
  onLoad,
  disabled,
  onImportLibrary,
}: {
  onLoad: (tree: BehaviorTree) => void;
  disabled: boolean;
  /** Adds a file's subtrees to the open tree. */
  onImportLibrary?: (tree: BehaviorTree) => void;
}) {
  const [files, setFiles] = useState<RepositoryTreeFile[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const folder = useRef<HTMLInputElement>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [types, setTypes] = useState<Record<string, TreeType | null>>({});
  const shown = files.filter(file => file.path.toLowerCase().includes(filter.toLowerCase())).slice(0, MAX_SHOWN + 1);
  const examples = files === exampleFiles;
  const listed = shown.slice(0, MAX_SHOWN);
  const unread = listed.find(file => !(file.path in types));
  // The type is in the file, so read the listed ones, one at a time.
  useEffect(() => {
    if (!unread) return;
    const controller = new AbortController();
    const settle = (type: TreeType | null) => {
      if (!controller.signal.aborted) setTypes(known => ({ ...known, [unread.path]: type }));
    };
    unread.load(controller.signal).then(
      tree => settle(treeTypeOf(tree)),
      () => settle(null)
    );
    return () => controller.abort();
  }, [unread]);
  const show = (name: string, found: RepositoryTreeFile[]) => {
    setFiles(found);
    setTypes({});
    setFolderName(name);
    setFilter('');
    setError(null);
  };
  const open = async (file: RepositoryTreeFile, add = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      const tree = await file.load(controller.signal);
      if (!controller.signal.aborted) {
        if (add) onImportLibrary?.(tree);
        else onLoad(tree);
      }
    } catch (err) {
      if (!controller.signal.aborted) setError((err as Error).message);
    } finally {
      if (request.current === controller) setBusy(false);
    }
  };
  return (
    <div className="bt-menu-section bt-repository-browser">
      <div className="bt-menu-section-top">
        <span className="bt-menu-label">Trees from a folder</span>
        {folderName && (
          <small className="bt-menu-note">
            {files.length} {files.length === 1 ? 'file' : 'files'}
          </small>
        )}
      </div>
      <button
        type="button"
        className="bt-menu-row"
        title={folderName && !examples ? 'Choose another folder' : undefined}
        disabled={disabled || busy}
        onClick={() => folder.current?.click()}
      >
        <FiFolder aria-hidden="true" />
        <span className="bt-menu-row-label">{folderName && !examples ? folderName : 'Open folder'}</span>
      </button>
      <button
        type="button"
        className="bt-menu-row"
        aria-pressed={examples}
        disabled={disabled || busy}
        onClick={() => show('Examples', exampleFiles)}
      >
        <FiBookOpen aria-hidden="true" />
        <span className="bt-menu-row-label">Examples</span>
      </button>
      <input
        ref={folder}
        type="file"
        multiple
        hidden
        aria-label="Repository folder"
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={event => {
          const selected = Array.from(event.target.files || []);
          if (!selected.length) return;
          show(selected[0].webkitRelativePath.split('/')[0] || 'Selected folder', localRepositoryFiles(selected));
          event.target.value = '';
        }}
      />
      {busy && <p role="status">Opening tree…</p>}
      {error && (
        <p role="alert" className="bt-native-error">
          {error}
        </p>
      )}
      {folderName && (
        <>
          <input
            type="search"
            aria-label="Search repository trees"
            placeholder="Search files or folders…"
            value={filter}
            onChange={event => setFilter(event.target.value)}
          />
          <ul className="bt-repository-files" aria-label="Folder tree files">
            {listed.map(file => {
              const parts = file.path.split('/');
              const name = parts.pop()!;
              const directory = parts.slice(1).join('/') || folderName;
              return (
                <li className="bt-menu-tree-item" key={file.path}>
                  <button
                    type="button"
                    className="bt-menu-row"
                    disabled={disabled || busy}
                    aria-label={`Open ${file.path}`}
                    title={file.path}
                    onClick={() => void open(file)}
                  >
                    <TreeTypeIcon type={types[file.path] ?? (file.format === 'JSON' ? 'json' : null)} />
                    <span className="bt-folder-file-info">
                      <strong>{name}</strong>
                      <small>{directory}</small>
                    </span>
                  </button>
                  {onImportLibrary && file.format === 'XML' && (
                    <button
                      type="button"
                      className="ui-close"
                      disabled={disabled || busy}
                      aria-label={`Add subtrees from ${file.path}`}
                      title="Add its subtrees to this tree"
                      onClick={() => void open(file, true)}
                    >
                      <FiPlus aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {shown.length > MAX_SHOWN && <p className="bt-menu-hint">Showing the first {MAX_SHOWN}. Search to see others.</p>}
          {shown.length === 0 && (
            <p className="bt-menu-hint">
              {files.length ? 'No matching tree files.' : 'This folder has no JSON or XML tree files.'}
            </p>
          )}
        </>
      )}
    </div>
  );
}
