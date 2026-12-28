import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { ProjectExplorer, buildTree } from '../src/pages/projects/ProjectExplorer';
import type { FileEntry } from '../src/pages/projects/types';

describe('buildTree', () => {
  it('converts a flat list into a hierarchy with folders first', () => {
    const entries: FileEntry[] = [
      { path: 'docker-compose.yml', dir: false, size: 100, mtime: 1 },
      { path: 'scripts', dir: true, size: 0, mtime: 1 },
      { path: 'scripts/deploy.sh', dir: false, size: 50, mtime: 1 },
      { path: 'scripts/nested', dir: true, size: 0, mtime: 1 },
      { path: 'scripts/nested/test.sh', dir: false, size: 20, mtime: 1 },
      { path: '.env', dir: false, size: 10, mtime: 1 },
    ];

    const tree = buildTree(entries);
    expect(tree.map((n) => n.name)).toEqual(['scripts', '.env', 'docker-compose.yml']);
    const scripts = tree.find((n) => n.name === 'scripts');
    expect(scripts?.children.map((n) => n.name)).toEqual(['nested', 'deploy.sh']);
    const nested = scripts?.children.find((n) => n.name === 'nested');
    expect(nested?.children.map((n) => n.name)).toEqual(['test.sh']);
  });
});

describe('ProjectExplorer Component', () => {
  const entries: FileEntry[] = [
    { path: 'docker-compose.yml', dir: false, size: 100, mtime: 1 },
    { path: 'scripts', dir: true, size: 0, mtime: 1 },
    { path: 'scripts/deploy.sh', dir: false, size: 50, mtime: 1 },
    { path: '.env', dir: false, size: 10, mtime: 1 },
  ];

  it('renders files and folders, and responds to clicks', () => {
    const onSelect = vi.fn();
    const onDelete = vi.fn();
    render(
      <ProjectExplorer
        tree={entries}
        activeFile="docker-compose.yml"
        errorFiles={new Map([['docker-compose.yml', 1]])}
        onSelectFile={onSelect}
        onCreateFile={vi.fn()}
        onCreateDir={vi.fn()}
        onDelete={onDelete}
        isOpen={true}
        onToggleOpen={vi.fn()}
      />
    );

    expect(screen.getByText('docker-compose.yml')).toBeInTheDocument();
    expect(screen.getByText('scripts')).toBeInTheDocument();
    expect(screen.getByText('deploy.sh')).toBeInTheDocument();
    expect(screen.getByText('1 error')).toBeInTheDocument();

    fireEvent.click(screen.getByText('deploy.sh'));
    expect(onSelect).toHaveBeenCalledWith('scripts/deploy.sh');
  });

  it('allows collapsing folders on click', () => {
    render(
      <ProjectExplorer
        tree={entries}
        activeFile="docker-compose.yml"
        onSelectFile={vi.fn()}
        onCreateFile={vi.fn()}
        onCreateDir={vi.fn()}
        onDelete={vi.fn()}
        isOpen={true}
        onToggleOpen={vi.fn()}
      />
    );

    expect(screen.getByText('deploy.sh')).toBeInTheDocument();
    fireEvent.click(screen.getByText('scripts'));
    expect(screen.queryByText('deploy.sh')).not.toBeInTheDocument();
  });
});
