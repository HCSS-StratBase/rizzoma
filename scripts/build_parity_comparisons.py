#!/usr/bin/env python3
"""Build legacy/current side-by-side comparison sheets for the parity gate.

Pairs a legacy capture (260714-legacy-reference-archive or the Feb reference
set) with its counterpart in the newest current-app feature sweep, side by side
with labels. Output goes to <sweep>/legacy-current-comparisons/.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

import os
REPO = Path(os.environ.get('RIZZOMA_REPO', '/mnt/c/Rizzoma'))
LEGACY_NEW = REPO / 'screenshots/260714-legacy-reference-archive'
LEGACY_FEB = REPO / 'screenshots/260224-2343-rizzoma-live-reference/feature/rizzoma-core-features'
SWEEP = Path(sys.argv[1]) if len(sys.argv) > 1 else None
assert SWEEP and SWEEP.is_dir(), 'usage: build_parity_comparisons.py <sweep-dir>'
OUT = SWEEP / 'legacy-current-comparisons'
OUT.mkdir(exist_ok=True)


def cur(slug):
    """Current capture by its name, whatever number the sweep gave it.

    The sweep renumbers its captures when a feature is added or removed, so a fixed
    '001-...' name broke this builder (1 of 16 comparisons on 30 Nov 2026)."""
    hits = sorted(SWEEP.glob(f'[0-9][0-9][0-9]-{slug}.png'))
    return hits[-1] if hits else SWEEP / f'missing-{slug}.png'


# (out-name, legacy file, current file, note)
PAIRS = [
    ('signin_vs_signin', LEGACY_NEW / '002-signin-form.png', cur('logged-out-sign-in-form'),
     'Auth entry: legacy sign-in vs current sign-in form'),
    ('signup_vs_signup', LEGACY_NEW / '003-signup-form.png', cur('logged-out-sign-up-form'),
     'Registration surfaces'),
    ('topics_list_vs_topics_list', LEGACY_NEW / '010-topics-list-default.png', cur('nav-topics-tab-and-searchable-topic-list'),
     'Topics list: left rail, previews, unread badges'),
    ('search_vs_search', LEGACY_NEW / '012-topics-search-results.png', cur('topics-search-filter-typed'),
     'Topic search'),
    ('mentions_vs_mentions', LEGACY_NEW / '014-nav-mentions.png', cur('nav-mentions-tab'),
     'Mentions inbox'),
    ('tasks_vs_tasks', LEGACY_NEW / '015-nav-tasks.png', cur('nav-tasks-tab'),
     'Tasks inbox'),
    ('publics_vs_publics', LEGACY_NEW / '016-nav-publics.png', cur('nav-publics-tab'),
     'Publics directory'),
    ('store_vs_store', LEGACY_NEW / '017-nav-store.png', cur('nav-store-tab'),
     'Gadget store'),
    ('teams_vs_teams', LEGACY_NEW / '018-nav-teams.png', cur('nav-teams-tab'),
     'Teams'),
    ('topic_view_vs_topic_view', LEGACY_NEW / '030-topic-view-default.png', cur('topic-landing-collapsed-blb-toc'),
     'Topic landing: BLB ToC with folded [+] markers'),
    ('share_vs_share', LEGACY_NEW / '032-share-modal.png', cur('share-settings-modal-open'),
     'Share/access modal'),
    ('invite_vs_invite', LEGACY_NEW / '034-manage-members.png', cur('invite-participants-modal-open'),
     'Participants / invite'),
    ('blip_menu_vs_read_toolbar', LEGACY_NEW / '060-blip-activated-menu.png', cur('expanded-blip-read-toolbar'),
     'Active blip menu (single-blip chrome)'),
    ('edit_ribbon_vs_edit_toolbar', LEGACY_NEW / '063-root-edit-mode-ribbon.png', cur('edit-toolbar-full-rich-text-controls'),
     'Edit-mode ribbon'),
    ('link_popup_vs_link', LEGACY_NEW / '064-edit-link-popup.png', cur('edit-overflow-menu-open'),
     'Link/overflow editing affordances'),
    ('fractal1_vs_fractal', LEGACY_NEW / '051-fractal-unfold-level-1.png', cur('inline-marker-after-click-expanded'),
     'One [+] expanded inline'),
    ('fractal_deep_vs_depth10', LEGACY_NEW / '055-fractal-unfold-level-5.png', cur('blb-fractal-spine-expanded-depth10'),
     'Deep fractal indentation'),
    ('folded_toc_vs_folded_toc', LEGACY_NEW / '059-fractal-refolded.png', cur('blb-fractal-collapsed-toc'),
     'Collapse-by-default ToC'),
    ('mindmap_vs_mindmap', LEGACY_NEW / '037-mindmap-view.png', cur('right-panel-mind-map-selected'),
     'Mind-map view'),
    ('textview_vs_textview', LEGACY_NEW / '036-text-view.png', cur('right-panel-text-view-selected'),
     'Text view'),
    ('gear_vs_gear', LEGACY_NEW / '061-blip-gear-menu.png', cur('read-gear-menu-open'),
     'Per-blip gear menu'),
    ('playback_vs_playback', LEGACY_NEW / '069-playback-ui.png', cur('per-blip-playback-history-modal'),
     'History / playback'),
    ('mobile_vs_mobile', LEGACY_NEW / '091-mobile-topic-view.png', cur('mobile-topic-content-view'),
     'Mobile topic view'),
    ('legacy_blip_view_vs_read', LEGACY_FEB / 'rizzoma-blip-view.png', cur('expanded-blip-read-toolbar'),
     'Feb reference: blip view vs current read toolbar'),
]

PANEL_W, PANEL_H, HDR = 880, 600, 40
made, missing = 0, []
for name, legacy, current, note_txt in PAIRS:
    if not legacy.exists() or not current.exists():
        missing.append((name, str(legacy if not legacy.exists() else current)))
        continue
    sheet = Image.new('RGB', (PANEL_W * 2 + 60, PANEL_H + HDR + 40), 'white')
    d = ImageDraw.Draw(sheet)
    d.text((20, 10), f'LEGACY rizzoma.com — {note_txt}', fill='black')
    d.text((PANEL_W + 60, 10), 'CURRENT 138-201-62-161.nip.io', fill='black')
    for i, src in enumerate((legacy, current)):
        img = Image.open(src).convert('RGB')
        img.thumbnail((PANEL_W, PANEL_H))
        sheet.paste(img, (20 + i * (PANEL_W + 40), HDR))
    out = OUT / f'{name}.png'
    sheet.save(out)
    made += 1
    print(f'✓ {out.name}')
print(f'\nmade={made} missing={len(missing)}')
for n, m in missing:
    print(f'  missing for {n}: {m}')
