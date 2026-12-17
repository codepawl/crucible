import './site-chrome.js';
import './site.css';
import './documentation.css';
import { isVideoUrl } from './changelog-media.js';

const article = document.querySelector('#doc-article');
const versionList = document.querySelector('#doc-toc');
const topicMenu = document.querySelector('#doc-topic-menu');
const desktopTopics = matchMedia('(min-width: 1051px)');
const issueBase = 'https://github.com/codepawl/crucible/issues/';
topicMenu.open = desktopTopics.matches;
desktopTopics.addEventListener('change', () => { topicMenu.open = desktopTopics.matches; });

const svgNamespace = 'http://www.w3.org/2000/svg';

const VISIBLE_MINOR_RELEASES = 5;

function opticalIcon(pathData, className = 'icon') {
  const icon = document.createElementNS(svgNamespace, 'svg');
  icon.setAttribute('class', className);
  icon.setAttribute('width', '16');
  icon.setAttribute('height', '16');
  icon.setAttribute('viewBox', '0 0 20 20');
  icon.setAttribute('fill', 'currentColor');
  icon.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(svgNamespace, 'path');
  shape.setAttribute('d', pathData);
  icon.append(shape);
  return icon;
}

function breakingIcon() {
  return opticalIcon(
    'M10 2.5a7.5 7.5 0 1 1 0 15 7.5 7.5 0 0 1 0-15Zm0 1.2a6.3 6.3 0 1 0 0 12.6 6.3 6.3 0 0 0 0-12.6Zm0 5.1c.33 0 .6.27.6.6v4.1a.6.6 0 1 1-1.2 0V9.4c0-.33.27-.6.6-.6Zm0-2.4a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z',
    'icon change-breaking-icon',
  );
}

function releaseLedgerDoodle() {
  const doodle = document.createElementNS(svgNamespace, 'svg');
  doodle.setAttribute('class', 'doodle-svg');
  doodle.setAttribute('width', '64');
  doodle.setAttribute('height', '64');
  doodle.setAttribute('viewBox', '0 0 64 64');
  doodle.setAttribute('fill', 'none');
  doodle.setAttribute('stroke', 'currentColor');
  doodle.setAttribute('stroke-width', '2.1');
  doodle.setAttribute('stroke-linecap', 'round');
  doodle.setAttribute('stroke-linejoin', 'round');
  doodle.setAttribute('aria-hidden', 'true');
  const wash = document.createElementNS(svgNamespace, 'path');
  wash.setAttribute('class', 'doodle-wash');
  wash.setAttribute('stroke', 'none');
  wash.setAttribute('d', 'M16 18c8-7 24-7 32 1 8 8 7 24-2 32-9 8-24 8-32-1-7-8-6-24 2-32Z');
  doodle.append(wash);
  for (const pathData of [
    'M18 14.5c9.6-1.4 19.6-1.3 29 .4.9 11.4.8 23.2-.5 34.4-9.5 1.3-19.3 1.2-28.6-.4-.9-11.2-.9-22.8.1-34.4Z',
    'M24 24.5c5.8-.6 11.8-.6 17.5.2',
    'M24 33c5.4-.5 11-.4 16.5.3',
    'M24 41.5c4.2-.4 8.5-.3 12.6.3',
  ]) {
    const strokePath = document.createElementNS(svgNamespace, 'path');
    strokePath.setAttribute('d', pathData);
    doodle.append(strokePath);
  }
  return doodle;
}

function minorKey(version) {
  const match = /^(\d+\.\d+)/.exec(String(version));
  return match ? match[1] : String(version);
}

// Entry text uses `code` spans. Build nodes instead of HTML so the text can never inject markup.
function appendText(parent, text) {
  text.split('`').forEach((piece, index) => {
    if (index % 2 === 1) {
      const code = document.createElement('code');
      code.textContent = piece;
      parent.append(code);
    } else {
      parent.append(piece);
    }
  });
}

// A clip plays like a GIF: muted, looping and inline. A picture loads when it scrolls near.
function mediaElement(media) {
  if (isVideoUrl(media.url)) {
    const video = document.createElement('video');
    video.className = 'change-media';
    video.src = media.url;
    video.muted = true;
    video.loop = true;
    video.autoplay = true;
    video.playsInline = true;
    video.setAttribute('aria-label', media.alt);
    return video;
  }
  const image = document.createElement('img');
  image.className = 'change-media';
  image.src = media.url;
  image.alt = media.alt;
  image.loading = 'lazy';
  image.decoding = 'async';
  return image;
}

function entryRow(entry) {
  const row = document.createElement('li');
  row.className = 'change-entry';
  const issue = document.createElement('span');
  issue.className = 'change-issue';
  if (entry.issue !== null) {
    const link = document.createElement('a');
    link.href = `${issueBase}${entry.issue}`;
    link.textContent = `#${entry.issue}`;
    issue.append(link);
  }
  const text = document.createElement('p');
  if (entry.breaking) {
    const label = document.createElement('span');
    label.className = 'change-breaking';
    label.append(breakingIcon(), 'Breaking');
    text.append(label);
  }
  // The issue column already links the number, so a trailing "(#N)" for the same issue is dropped.
  const trailingIssue = entry.issue === null ? null : new RegExp(`\\s*\\(#${entry.issue}\\)$`);
  appendText(text, trailingIssue ? entry.text.replace(trailingIssue, '') : entry.text);
  if (entry.media) text.append(mediaElement(entry.media));
  row.append(issue, text);
  return row;
}

function versionSection(id, title, entries) {
  const section = document.createElement('section');
  section.id = id;
  const heading = document.createElement('h2');
  heading.textContent = title;
  section.append(heading);
  // Entries come in runs that share a group. Each run gets its own heading and list.
  let list = null;
  let currentGroup;
  for (const entry of entries) {
    const group = entry.group ?? null;
    if (!list || group !== currentGroup) {
      if (group) {
        const groupHeading = document.createElement('h3');
        groupHeading.textContent = group;
        section.append(groupHeading);
      }
      list = document.createElement('ul');
      list.className = 'change-list';
      section.append(list);
      currentGroup = group;
    }
    list.append(entryRow(entry));
  }
  return section;
}

function render(data) {
  const sections = [];
  if (data.unreleased.length > 0) sections.push({ id: 'unreleased', title: 'Unreleased', entries: data.unreleased, archived: false });
  const recentMinors = new Set();
  for (const release of data.released) {
    const minor = minorKey(release.version);
    if (recentMinors.size < VISIBLE_MINOR_RELEASES) recentMinors.add(minor);
    sections.push({
      id: `v${release.version}`,
      title: release.version,
      entries: release.entries,
      archived: !recentMinors.has(minor),
    });
  }

  const header = document.createElement('header');
  header.className = 'changelog-header';
  const title = document.createElement('h1');
  title.textContent = 'Changelog';
  header.append(releaseLedgerDoodle(), title);

  const nodes = [header];
  const latestRelease = data.released[0];
  if (latestRelease) {
    const banner = document.createElement('div');
    banner.className = 'changelog-latest-banner';
    const copy = document.createElement('div');
    const heading = document.createElement('strong');
    heading.textContent = `Latest release: v${latestRelease.version}`;
    const summaryText = document.createElement('span');
    summaryText.textContent = `${latestRelease.entries.length} changes shipped in this release.`;
    copy.append(heading, summaryText);
    const jump = document.createElement('a');
    jump.href = `#v${latestRelease.version}`;
    jump.append('Jump to notes', opticalIcon('M11.15 4.65a.5.5 0 0 1 .7 0l5 5a.5.5 0 0 1 0 .7l-5 5a.5.5 0 0 1-.7-.7L15.29 10.5H3.5a.5.5 0 0 1 0-1h11.79l-4.14-4.15a.5.5 0 0 1 0-.7Z'));
    banner.append(copy, jump);
    nodes.push(banner);
  }

  const recentSections = sections.filter((section) => !section.archived);
  const olderSections = sections.filter((section) => section.archived);
  for (const section of recentSections) {
    nodes.push(versionSection(section.id, section.title, section.entries));
  }

  let archiveDetails = null;
  if (olderSections.length > 0) {
    archiveDetails = document.createElement('details');
    archiveDetails.className = 'changelog-archive';
    const archiveSummary = document.createElement('summary');
    const summaryLabel = document.createElement('span');
    summaryLabel.textContent = `Older releases (${olderSections.length} versions)`;
    archiveSummary.append(
      summaryLabel,
      opticalIcon('M14.13 7.16a.6.6 0 0 1 .85-.04c.24.22.26.6.04.85l-4.58 5.04a.6.6 0 0 1-.88 0L4.98 7.97a.6.6 0 1 1 .88-.81L10 11.71l4.13-4.55Z'),
    );
    archiveDetails.append(archiveSummary);
    for (const section of olderSections) {
      archiveDetails.append(versionSection(section.id, section.title, section.entries));
    }
    nodes.push(archiveDetails);
  }

  article.replaceChildren(...nodes);
  const openIfArchived = (targetId) => {
    if (!archiveDetails || !targetId) return;
    if (olderSections.some((section) => section.id === targetId)) {
      archiveDetails.open = true;
    }
  };
  versionList.replaceChildren(...sections.map((section) => {
    const link = document.createElement('a');
    link.href = `#${section.id}`;
    link.textContent = section.title;
    if (section.archived) {
      link.addEventListener('click', () => {
        openIfArchived(section.id);
      });
    }
    return link;
  }));
  document.querySelector('#doc-topic-name').textContent = sections[0]?.title ?? '';
  if (location.hash) {
    const targetId = location.hash.slice(1);
    openIfArchived(targetId);
    document.getElementById(targetId)?.scrollIntoView();
  }
}

try {
  const response = await fetch('/changelog.json');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  render(await response.json());
} catch {
  const fallback = document.createElement('a');
  fallback.href = '/changelog.md';
  fallback.textContent = 'plain-text changelog';
  article.replaceChildren('The changelog could not be loaded. Read the ', fallback, ' instead.');
}
