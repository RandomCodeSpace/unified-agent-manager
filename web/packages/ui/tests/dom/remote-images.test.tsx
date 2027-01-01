// Web images in Markdown: trusted origins load at once, any other waits for a click.
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Markdown } from '../../src/components/common';
import { InThread, renderText } from './render';

const happy = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;
let before = '';
beforeEach(() => {
  before = window.location.href;
  happy.setURL('https://uam.test/');
});
afterEach(() => happy.setURL(before));

const gitlab = { host: 'gitlab.test', path: 'group/project' };

const image = (alt: string, src: string) => `![${alt}](${src})`;

describe('remote images', () => {
  test.each([
    ['this server', 'https://uam.test/api/sessions/t1/view/a.png'],
    ['the GitLab host', 'https://gitlab.test/group/project/uploads/c.png'],
  ])('an image from %s loads at once', (_, src) => {
    render(
      <InThread origin={gitlab}>
        <Markdown text={image('shot', src)} />
      </InThread>,
    );
    const img = screen.getByRole('img', { name: 'shot' });
    expect(img.getAttribute('src')).toBe(src);
    expect(screen.queryByRole('button', { name: /Load image/ })).toBeNull();
  });

  test('an image from another origin is a card with its host until Load image is used', async () => {
    const user = userEvent.setup();
    const src = 'https://other.example/track.png?q=1';
    const view = render(
      <InThread origin={gitlab}>
        <Markdown text={image('chart', src)} />
      </InThread>,
    );
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.textContent).toContain('chart');
    expect(screen.getByRole('link', { name: 'other.example' }).getAttribute('href')).toBe(src);
    await user.click(screen.getByRole('button', { name: 'Load image from other.example' }));
    const img = screen.getByRole('img', { name: 'chart' });
    expect(img.getAttribute('src')).toBe(src);
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img.getAttribute('loading')).toBe('lazy');
  });

  test.each([
    'https://gitlab.test.other.example/x.png',
    'https://evilgitlab.test/x.png',
    'https://gitlab.test:8443/x.png',
    'https://uam.test:444/x.png',
    'https://sub.uam.test/x.png',
  ])('a look-alike address is not trusted: %s', (src) => {
    const view = render(
      <InThread origin={gitlab}>
        <Markdown text={image('look', src)} />
      </InThread>,
    );
    expect(view.container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: `Load image from ${new URL(src).host}` })).toBeTruthy();
  });

  test('an http image from a trusted host stays a link card', () => {
    const view = render(
      <InThread origin={gitlab}>
        <Markdown text={image('plain', 'http://gitlab.test/x.png')} />
      </InThread>,
    );
    expect(view.container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: /Load image/ })).toBeNull();
    expect(screen.getByRole('link', { name: /plain/ }).getAttribute('href')).toBe('http://gitlab.test/x.png');
  });

  test('a loaded image stays loaded when its row mounts again', async () => {
    const user = userEvent.setup();
    const text = image('kept', 'https://kept.example/a.png');
    const first = renderText(<Markdown text={text} />);
    await user.click(screen.getByRole('button', { name: 'Load image from kept.example' }));
    first.unmount();
    renderText(<Markdown text={text} />);
    expect(screen.getByRole('img', { name: 'kept' }).getAttribute('src')).toBe('https://kept.example/a.png');
  });

  test('an address that does not parse is neither trusted nor loadable', () => {
    const view = render(
      <InThread origin={gitlab}>
        <Markdown text={image('broken', 'https://exa%20mple.com/a.png')} />
      </InThread>,
    );
    // It asks for nothing, and its name and address stand in its place.
    const picture = screen.getByRole('img', { name: 'broken' });
    expect(picture.getAttribute('src')).toBe('data:,');
    fireEvent.error(picture);
    expect(view.container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('button', { name: /Load image/ })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(view.container.textContent).toContain('broken');
  });
});

describe('data: images', () => {
  const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  test.each([
    ['a reply', true],
    ['an own message', false],
  ])('a data: image in %s shows inline; a data: link and a data: page as an image stay inert', (_, rich) => {
    const view = renderText(
      <Markdown
        rich={rich}
        text={`${image('dot', gif)}\n\n${image('page', 'data:text/html;base64,PHA+aGk8L3A+')}\n\n[open](data:image/gif;base64,R0lGODlhAQABAAAAACw=)`}
      />,
    );
    expect(screen.getByRole('img', { name: 'dot' }).getAttribute('src')).toBe(gif);
    expect(screen.queryByRole('img', { name: 'page' })).toBeNull();
    expect(view.container.querySelectorAll('[src^="data:"]')).toHaveLength(1);
    expect(view.container.querySelector('[href^="data:"]')).toBeNull();
  });
});
