export type InterfaceKnowledgeTopic =
    | 'overview'
    | 'gui_files'
    | 'gfx_files'
    | 'controls'
    | 'coordinates'
    | 'layout'
    | 'resolution_conditions'
    | 'sizes'
    | 'sprites'
    | 'scrollbars'
    | 'buttons_and_effects'
    | 'text_rendering'
    | 'custom_windows'
    | 'off_canvas_hiding'
    | 'debugging'
    | 'all';

export interface InterfaceKnowledgeQuery {
    topic?: InterfaceKnowledgeTopic;
    query?: string;
    elementType?: string;
    limit?: number;
}

export type InterfaceImplementationStatus = 'supported' | 'partial' | 'workflow_only';

interface InterfaceKnowledgeEntry {
    id: string;
    topics: readonly InterfaceKnowledgeTopic[];
    elementTypes: readonly string[];
    title: string;
    summary: string;
    safePatterns: readonly string[];
    unsafePatterns: readonly string[];
    keywords: readonly string[];
    riskLevel: 'reference' | 'engine_constraint' | 'crash_risk';
    evidence: {
        engine: readonly string[];
        vanilla: readonly string[];
        repository: readonly string[];
    };
    implementation: {
        status: InterfaceImplementationStatus;
        notes: string;
    };
}

export const INTERFACE_KNOWLEDGE_VERSION = 2;

// Rebuilt from the 4.6 decompilation, the installed 4.6.2 vanilla Interface
// corpus (181 .gui and 132 .gfx files), and this repository's parser/preview.
// The old Wiki revision 106757 snapshot is intentionally no longer bundled.
const SOURCE = {
    gameVersion: '4.6.2',
    engineSource: 'Stellaris 4.6 decompiled source (stellaris_4.6_source.cpp)',
    vanillaCorpus: {
        root: 'interface/',
        guiFiles: 181,
        gfxFiles: 132,
    },
    repositoryEvidence: [
        'packages/cwtools-shared/src/editors/guiParser.ts',
        'client/webview/guiLayout.ts',
        'client/webview/guiPreview.ts',
        'client/webview/guiVisuals.ts',
    ],
    evidencePolicy: 'Engine symbols and current repository/vanilla behavior take precedence. No stale wiki snapshot is embedded.',
} as const;

const ENTRIES: readonly InterfaceKnowledgeEntry[] = [
    {
        id: 'preserve_engine_bound_controls',
        topics: ['controls', 'custom_windows', 'off_canvas_hiding', 'layout'],
        elementTypes: ['containerWindowType', 'windowType', 'buttonType', 'effectButtonType', 'instantTextBoxType'],
        title: 'Preserve engine-bound controls outside the visible canvas',
        summary: 'Named controls can be addressed by hard-coded engine code. Keep their type, name, parent hierarchy and block present even when they are hidden off-canvas.',
        safePatterns: [
            'Keep the original control and move it far outside the visible frame when it must not show, matching vanilla practice such as x = -9999.',
            'Preserve established project constants and large negative or positive coordinates instead of normalizing them.',
            'Keep the control in its original parent unless the engine contract is understood and tested.',
        ],
        unsafePatterns: [
            'Deleting or renaming an apparently unused named control.',
            'Clamping every coordinate above 5000 or auto-arranging controls as cleanup.',
            'Moving an engine-bound control to another parent because the new hierarchy looks cleaner.',
        ],
        keywords: ['off canvas', 'off-cavas', 'engine bound', 'named control', 'invisible', 'compatibility', 'remove', 'rename'],
        riskLevel: 'crash_risk',
        evidence: {
            engine: ['Hard-coded interface lookup uses stable control names and object types.'],
            vanilla: ['interface/eventwindow.gui', 'interface/diplomacy_event_view.gui'],
            repository: ['guiLayout.ts: isOffCanvasElement', 'guiPreview.ts: static structure preview'],
        },
        implementation: {
            status: 'partial',
            notes: 'Parser keeps off-canvas blocks and preview renders them as ordinary elements. No engine lookup simulation exists; gui_draft can move one element but does not enforce contract preservation.',
        },
    },
    {
        id: 'custom_window_contract',
        topics: ['custom_windows', 'buttons_and_effects'],
        elementTypes: ['containerWindowType', 'windowType', 'effectButtonType'],
        title: 'Preserve custom_gui and engine window contracts',
        summary: 'Custom event windows and named vanilla views depend on expected control names, types and hierarchy. Static renaming or structural cleanup can look valid while breaking the runtime contract.',
        safePatterns: [
            'Edit the smallest property or child block needed for the target layout.',
            'Keep existing engine-recognized names, parent relationships and mandatory base blocks.',
            'Verify the current project and vanilla parent block before changing a custom window.',
        ],
        unsafePatterns: [
            'Treating a clean parse as proof that a custom_gui event window will bind correctly in game.',
            'Bulk renaming controls or flattening nested containers to simplify layout.',
        ],
        keywords: ['custom gui', 'custom_gui', 'event window', 'window contract', 'diplomacy', 'name', 'hierarchy', 'engine lookup'],
        riskLevel: 'crash_risk',
        evidence: {
            engine: ['Engine-bound windows and named controls use fixed object contracts.'],
            vanilla: ['interface/eventwindow.gui', 'interface/diplomacy_event_view.gui', 'interface/eventwindow.gfx'],
            repository: ['guiParser.ts: generic type parser', 'guiLayout.ts: hierarchy-aware positioning'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser preserves arbitrary named blocks and hierarchy, but does not emulate every custom_gui binding. Runtime binding remains an explicit verification gap.',
        },
    },
    {
        id: 'coordinate_anchor_model',
        topics: ['coordinates', 'layout', 'controls'],
        elementTypes: ['positionType', 'containerWindowType', 'windowType', 'buttonType', 'instantTextBoxType'],
        title: 'Resolve positions through parent frame, orientation, origo and percentages',
        summary: 'A child position is measured in the parent inner frame, then placed using the parent orientation anchor and the child origo. centerPosition selects the centered child origin. Percent coordinates scale with the corresponding parent dimension.',
        safePatterns: [
            'Change position and size relative to the actual parent inner frame.',
            'Keep orientation and origo when only moving an existing control.',
            'Use percentage positions or sizes when the layout is intended to follow a variable parent size.',
        ],
        unsafePatterns: [
            'Adding parent offsets and room coordinates together a second time.',
            'Assuming every coordinate is relative to the screen or to the canvas instead of the immediate parent.',
        ],
        keywords: ['position', 'orientation', 'origo', 'centerPosition', 'anchor', 'percentage', 'parent', 'coordinate', 'rounding'],
        riskLevel: 'engine_constraint',
        evidence: {
            engine: ['CGuiPosition::GetVector2', 'NPrivateHelper::CalculateOriginatedOrientedPosition'],
            vanilla: ['interface/frontend.gui', 'interface/colonize_planet_view.gui'],
            repository: ['guiParser.ts: getPos/getSize', 'guiLayout.ts: resolvePosition/computeTopLeft'],
        },
        implementation: {
            status: 'supported',
            notes: 'Parser and preview implement parent-relative positions, percentage flags, orientation anchors, origo and centerPosition. Complex nested template effects still depend on the resolved element hierarchy.',
        },
    },
    {
        id: 'margin_inner_box',
        topics: ['layout', 'coordinates', 'sizes'],
        elementTypes: ['containerWindowType', 'windowType', 'scrollAreaType'],
        title: 'Margin defines the child inner frame, not the container own rectangle',
        summary: 'The container background occupies the full outer rectangle. Margin shrinks the b58 inner frame used to place descendants, so margin must not be added to the container own position or subtracted from its own background size.',
        safePatterns: [
            'Use margin to reserve insets for child layout.',
            'Raise child coordinates relative to the reduced inner frame.',
        ],
        unsafePatterns: [
            'Shifting the container itself by its margin.',
            'Shrinking the background and treating that as the same feature as child insets.',
        ],
        keywords: ['margin', 'inner frame', 'b58', 'b50', 'container', 'padding', 'inset', 'background'],
        riskLevel: 'engine_constraint',
        evidence: {
            engine: ['CContainerWindow inner frame b58 and outer rectangle b50', 'CResolutionCondition::ReadMember'],
            vanilla: ['interface/colonize_planet_view.gui', 'interface/archaeology_view.gui'],
            repository: ['guiLayout.ts: computeInnerBounds', 'guiPreview.ts: drawElement inner bounds'],
        },
        implementation: {
            status: 'supported',
            notes: 'The layout preview computes a separate inner rectangle and positions descendants against it while preserving the outer background.',
        },
    },
    {
        id: 'resolution_overrides',
        topics: ['resolution_conditions', 'layout', 'coordinates', 'sizes'],
        elementTypes: ['if_resolution', 'if_scaled_resolution'],
        title: 'Apply resolution conditions in source order to logical or scaled screen dimensions',
        summary: 'if_resolution conditions test the logical screen width and height; if_scaled_resolution divides the screen dimensions by UI scale before checking min and max bounds. Because CResolutionCondition::ReadMember writes directly into the parent member during sequential parsing, any matching plain property written AFTER an if_resolution / if_scaled_resolution block overwrites the conditional override in game.',
        safePatterns: [
            'Place default properties BEFORE if_resolution / if_scaled_resolution blocks so later defaults never overwrite conditional overrides.',
            'Keep each override branch focused on the values that must differ by screen size.',
            'Verify the resulting element after applying all matching branches in source order.',
            'Remember that scaled conditions use a different coordinate basis than unscaled conditions.',
        ],
        unsafePatterns: [
            'Placing default spriteType, position, or maxWidth after an if_scaled_resolution block and expecting the conditional branch to win.',
            'Treating the branch block as a normal child element.',
            'Assuming the editor screen size is the game logical size without checking UI scale.',
        ],
        keywords: ['if_resolution', 'if_scaled_resolution', 'min_width', 'max_width', 'min_height', 'max_height', 'resolution', 'ui scale', 'responsive', 'order', 'shadowed'],
        riskLevel: 'engine_constraint',
        evidence: {
            engine: ['CResolutionCondition::ReadMember', 'CGuiType::ReadMember'],
            vanilla: ['interface/frontend.gui', 'interface/council_view.gui', 'interface/starbase_view.gui'],
            repository: ['guiParser.ts: extractResolutionRules', 'guiLayout.ts: resolveElementForResolution'],
        },
        implementation: {
            status: 'supported',
            notes: 'The parser respects sequential ReadMember overwrite order (shadowing conditional keys overwritten by later plain properties) and the preview applies remaining matching overrides.',
        },
    },
    {
        id: 'size_resolution_rules',
        topics: ['sizes', 'layout', 'text_rendering', 'controls'],
        elementTypes: ['instantTextBoxType', 'textboxType', 'editBoxType', 'iconType', 'buttonType', 'effectButtonType'],
        title: 'Apply element-specific size rules instead of forcing one rectangle rule',
        summary: 'Container and generic elements use explicit width/height or parser-compatible x/y size forms, including percentages and negative values that are relative to the parent. Instant text boxes use maxWidth/maxHeight instead of size. Icons and buttons backed by fixed sprite types (spriteType, frameAnimatedSpriteType, portraitType) stay at their single-frame sprite dimensions because CSprite inherits the no-op CGraphicalObject::SetSize; only resizable sprite types (corneredTileSpriteType, textSpriteType, pieChartType, progressbartype) or text-only buttons honor an explicit positive button size.',
        safePatterns: [
            'Inspect both the control type and the GFX sprite definition type before deciding whether size stretches the visual.',
            'Use maxWidth and maxHeight for instant text bounding boxes.',
            'Keep sprite frame dimensions, masking_texture, and borderSize in the GFX definition instead of expecting button size to stretch a plain spriteType.',
        ],
        unsafePatterns: [
            'Adding a size rectangle to a button backed by a plain spriteType and expecting the engine to stretch the bitmap.',
            'Editing only size when the visible extent is controlled by a sprite frame, border or maximum text width.',
        ],
        keywords: ['size', 'width', 'height', 'x y size', 'maxWidth', 'maxHeight', 'icon', 'text box', 'button', 'negative size', 'percentage', 'SetSize'],
        riskLevel: 'engine_constraint',
        evidence: {
            engine: ['CInstantTextBoxType::ReadMember', 'CIconType::ReadMember', 'CButtonStandard::CButtonStandard', 'CGraphicalObject::SetSize', 'CCorneredTileSprite::SetSize'],
            vanilla: ['interface/frontend.gui', 'interface/interface.gfx', 'interface/main.gfx'],
            repository: ['guiParser.ts: getSize', 'guiLayout.ts: effectiveSize'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser distinguishes text, icon, button and container sizing cases. Font metrics and some engine-specific layout combinations remain approximations in the preview.',
        },
    },
    {
        id: 'grid_and_overlap_layouts',
        topics: ['layout', 'controls'],
        elementTypes: ['gridBoxType', 'OverlappingElementsBoxType'],
        title: 'Use each container layout model for child placement',
        summary: 'gridBoxType lays children into slots using slotSize and the grid dimensions. OverlappingElementsBoxType places children consecutively with spacing, direction and format alignment, compressing the step when the children exceed the box.',
        safePatterns: [
            'Keep child order stable when positions depend on layout order.',
            'Set slotSize explicitly for grid layouts before tuning spacing.',
        ],
        unsafePatterns: [
            'Positioning every child manually when the parent is a grid or overlapping box that already controls placement.',
            'Assuming list spacing is measured in screen pixels without checking the engine layout mode.',
        ],
        keywords: ['gridBoxType', 'slotsize', 'slotSize', 'spacing', 'OverlappingElementsBoxType', 'format', 'center', 'right', 'compression'],
        riskLevel: 'reference',
        evidence: {
            engine: ['CGridBoxBase::SetSlotSize', 'COverlappingElementsBox layout calculation'],
            vanilla: ['interface/council_view.gui', 'interface/colonize_planet_view.gui', 'interface/archaeology_view.gui'],
            repository: ['guiLayout.ts: computeGridSlotOffset', 'guiLayout.ts: computeOverlapSlotOffsets'],
        },
        implementation: {
            status: 'partial',
            notes: 'The preview computes slot and overlap offsets for explicit children. Engine-side auto sizing and pagination still require visual comparison with vanilla or an in-game check.',
        },
    },
    {
        id: 'scrollbar_views',
        topics: ['scrollbars', 'controls', 'layout'],
        elementTypes: ['scrollbarType', 'extendedScrollbarType', 'verticalScrollbar', 'horizontalScrollbar'],
        title: 'Treat scrollbars as composite controls and respect horizontal or vertical type',
        summary: 'Scrollbars are separate controls or referenced container children. Extended scrollbars contain track, slider and button parts. The horizontal flag selects orientation, and containers can reference verticalScrollbar or horizontalScrollbar separately.',
        safePatterns: [
            'Edit the scrollbar template or referenced control instead of duplicating its child parts.',
            'Keep horizontal flags and referenced control names consistent.',
        ],
        unsafePatterns: [
            'Assuming a scrollbar is a single image that can replace the whole composite block.',
            'Changing direction on only one of the scrollbar parts.',
        ],
        keywords: ['scrollbar', 'verticalScrollbar', 'horizontalScrollbar', 'extendedScrollbarType', 'track', 'slider', 'decreaseButton', 'increaseButton', 'horizontal'],
        riskLevel: 'reference',
        evidence: {
            engine: ['Composite scrollbar controls with track, slider and increment/decrement buttons.'],
            vanilla: ['interface/core.gui', 'interface/the_shroud.gui'],
            repository: ['guiParser.ts: injectScrollbars', 'guiPreview.ts: scrollbar rendering'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser preserves and injects scrollbar structures and draws their static parts. Runtime scroll offset and input behavior are not simulated.',
        },
    },
    {
        id: 'sprite_frames_and_nine_slice',
        topics: ['sprites', 'gfx_files', 'controls'],
        elementTypes: ['spriteType', 'quadTextureSprite', 'corneredTileSpriteType', 'animatedTexture'],
        title: 'Separate sprite frame slicing from element sizing',
        summary: 'GFX definitions bind names to texture files and frame metadata. noOfFrames describes horizontal strips by default and vertical strips when horizontal is false; borderSize controls nine-slice corners; default_frame supplies a fallback frame. These fields affect the visible element bounds.',
        safePatterns: [
            'Verify the sprite name in current .gfx before changing a GUI reference.',
            'Keep frame count, horizontal direction and borderSize together when replacing a sprite texture.',
        ],
        unsafePatterns: [
            'Swapping a texture file while leaving incompatible frame count or border settings.',
            'Using automatic sprite cleanup when the resource may be referenced from another GUI file.',
        ],
        keywords: ['spriteType', 'quadTextureSprite', 'texturefile', 'noOfFrames', 'horizontal', 'borderSize', 'corneredTileSpriteType', 'default_frame', 'nine slice', 'frame'],
        riskLevel: 'reference',
        evidence: {
            engine: ['Sprite and GUI element resource binding in the interface subsystem.'],
            vanilla: ['interface/interface.gfx', 'interface/main.gfx', 'interface/government_view.gfx'],
            repository: ['guiParser.ts: parseGuiGfxFile', 'guiLayout.ts: getSingleFrameTextureSize', 'guiVisuals.ts: applyGuiImageStyles'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser and preview support frame strips, the 90-degree nine-slice bug fix and common border sizes. Shader-driven sprites and special runtime effects can still differ from static preview.',
        },
    },
    {
        id: 'button_types_and_effects',
        topics: ['buttons_and_effects', 'controls'],
        elementTypes: ['buttonType', 'effectButtonType', 'guiButtonType'],
        title: 'Distinguish ordinary buttons from effect buttons and resolve their references',
        summary: 'buttonType uses ordinary visual button behavior, while effectButtonType connects an action to an effect identifier. The effect must be traced to /common/button_effects/ before editing a button contract.',
        safePatterns: [
            'Preserve the original button type unless the task specifically requires changing interaction behavior.',
            'Trace effect identifiers through the project and vanilla before renaming or repurposing them.',
        ],
        unsafePatterns: [
            'Renaming an effect identifier solely because the GUI parser accepts a new name.',
            'Assuming a static visual preview proves the click action will still work.',
        ],
        keywords: ['buttonType', 'effectButtonType', 'guiButtonType', 'button effect', 'pdx_effect', 'button_effects', 'click', 'tooltip'],
        riskLevel: 'engine_constraint',
        evidence: {
            engine: ['CButtonStandard and effect-button binding', 'CEffectButton'],
            vanilla: ['interface/frontend.gui', 'common/button_effects'],
            repository: ['guiParser.ts: type normalization', 'guiPreview.ts: button rendering', 'guiDraft.ts: bounded geometry and scalar property editor'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser preserves button type and effect text for inspection. The preview does not execute click effects; gui_draft can change one element position/size and whitelisted scalar fields, but not effect behavior or arbitrary structure.',
        },
    },
    {
        id: 'progress_and_pie_visuals',
        topics: ['sprites', 'gfx_files', 'controls'],
        elementTypes: ['progressbarType', 'progressBarType', 'pieChartType'],
        title: 'Preserve progressbar and pie chart sprite metadata',
        summary: 'progressbarType definitions can provide textureFile1/textureFile2 and color layers; sprite and progressbar entries are case-insensitive in real project files. pieChartType carries its own color list and size and is tied to a GFX item rather than a normal element rectangle.',
        safePatterns: [
            'Keep both texture layers and color fields when modifying progress bars.',
            'Validate GFX references with current vanilla and project files.',
        ],
        unsafePatterns: [
            'Treating progressbarType or pieChartType as a generic sprite and dropping extra fields.',
            'Assuming the preview renders shader-exact progress or pie visuals.',
        ],
        keywords: ['progressbarType', 'progressBarType', 'pieChartType', 'textureFile1', 'textureFile2', 'colortwo', 'pieSize', 'pie chart', 'progress bar'],
        riskLevel: 'reference',
        evidence: {
            engine: ['C2dPieChartType and progressbar sprite definitions in the interface graphics layer.'],
            vanilla: ['interface/main.gfx', 'interface/ideologies.gfx', 'interface/diplomacy_view.gfx'],
            repository: ['guiParser.ts: parseGuiGfxFile', 'guiPreview.ts: progress and pie drawing', 'guiDraft.ts: bounded geometry and scalar editing'],
        },
        implementation: {
            status: 'partial',
            notes: 'The parser reads texture files, layer colors and pie size; the preview draws static layers and slices. Engine shader and animation details remain unverified.',
        },
    },
    {
        id: 'text_and_localization_rendering',
        topics: ['text_rendering', 'controls'],
        elementTypes: ['instantTextBoxType', 'textboxType', 'editBoxType', 'buttonType'],
        title: 'Separate static text layout from runtime localization values',
        summary: 'Text controls carry text, font, format, maxWidth/maxHeight, text_color_code, vertical_alignment and related properties. Localization keys and scripted text may resolve differently at runtime; a static preview cannot prove the final text, width or localized tooltip.',
        safePatterns: [
            'Keep text keys, font identifiers and text_color_code fields as separate interfaces.',
            'Check the relevant localisation entries and the actual font metrics before resizing a text control.',
        ],
        unsafePatterns: [
            'Rewriting a localisation key that looks unused without checking runtime references.',
            'Treating the preview text width as exact for every language.',
        ],
        keywords: ['text', 'font', 'format', 'text_color_code', 'vertical_alignment', 'instantTextBoxType', 'textboxType', 'editBoxType', 'localisation', 'localization', 'buttonText'],
        riskLevel: 'reference',
        evidence: {
            engine: ['CInstantTextBoxType::ReadMember', 'CGuiType text and font fields'],
            vanilla: ['interface/frontend.gui', 'interface/eventwindow.gui', 'interface/interface.gfx'],
            repository: ['guiParser.ts: text fields', 'guiPreview.ts: text rendering', 'guiDraft.ts: no text mutation support'],
        },
        implementation: {
            status: 'partial',
            notes: 'The preview renders resolved text and simple wrapping, but font metrics, unsaved localisation state and scripted runtime text can differ.',
        },
    },
    {
        id: 'debugging_verification',
        topics: ['debugging', 'overview'],
        elementTypes: [],
        title: 'Use static evidence, preview capture and in-game checks as distinct verification layers',
        summary: 'A clean parse and an editor preview are necessary but not sufficient. Check current project and vanilla blocks, resolve GFX and effect references, run diagnostics, capture the preview, then use an in-game check for engine-bound controls and runtime effects.',
        safePatterns: [
            'Record the GUI block, GFX reference and affected script identifier before editing.',
            'Run get_diagnostics after writing and inspect both parser and preview results.',
        ],
        unsafePatterns: [
            'Reporting a GUI change as complete from a syntax pass alone.',
            'Using a screenshot as proof of runtime click behavior.',
        ],
        keywords: ['debug', 'validation', 'diagnostics', 'preview', 'screenshot', 'guibounds', 'debugtooltip', 'in-game', 'verification'],
        riskLevel: 'reference',
        evidence: {
            engine: ['Interface runtime behavior depends on engine object binding and callbacks.'],
            vanilla: ['interface/frontend.gui', 'interface/eventwindow.gui'],
            repository: ['tools: get_diagnostics, get_pdx_block, gui_draft, capture_gui_preview', 'guiPreview.ts: static preview boundary'],
        },
        implementation: {
            status: 'workflow_only',
            notes: 'The repository exposes read, editing, diagnostics and screenshot tools, but no MCP tool can execute the game client or prove runtime behavior.',
        },
    },
];

const TOPICS = new Set<InterfaceKnowledgeTopic>([
    'overview',
    'gui_files',
    'gfx_files',
    'controls',
    'coordinates',
    'layout',
    'resolution_conditions',
    'sizes',
    'sprites',
    'scrollbars',
    'buttons_and_effects',
    'text_rendering',
    'custom_windows',
    'off_canvas_hiding',
    'debugging',
    'all',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function stringField(record: Record<string, unknown> | undefined, key: string): string {
    return typeof record?.[key] === 'string' ? record[key].trim() : '';
}

function tokens(value: string): string[] {
    return value.toLowerCase().match(/[a-z0-9_./@-]{2,}|[\u4e00-\u9fff]{2,}/g)?.slice(0, 24) ?? [];
}

function normalizeTopic(value: unknown): InterfaceKnowledgeTopic {
    return typeof value === 'string' && TOPICS.has(value as InterfaceKnowledgeTopic)
        ? value as InterfaceKnowledgeTopic
        : 'all';
}

export function queryInterfaceKnowledge(input: unknown = {}): Record<string, unknown> {
    const args = asRecord(input);
    const topic = normalizeTopic(args?.topic);
    const query = stringField(args, 'query');
    const elementType = stringField(args, 'elementType');
    const queryTokens = tokens(query + ' ' + elementType);
    const element = elementType.toLowerCase();
    const rawLimit = typeof args?.limit === 'number' && Number.isFinite(args.limit) ? Math.floor(args.limit) : 5;
    const limit = Math.max(1, Math.min(rawLimit, 10));

    const ranked = ENTRIES
        .map((entry, index) => {
            const searchable = [
                entry.id,
                entry.title,
                entry.summary,
                ...entry.keywords,
                ...entry.safePatterns,
                ...entry.unsafePatterns,
                ...entry.elementTypes,
                ...entry.evidence.engine,
            ].join(' ').toLowerCase();
            const topicScore = topic === 'all' || entry.topics.includes(topic) ? 20 : 0;
            const elementTypeScore = element && entry.elementTypes.some(value => value.toLowerCase() === element) ? 12 : 0;
            const tokenScore = queryTokens.reduce((score, token) =>
                score + (searchable.includes(token) ? 4 : 0), 0);
            const riskScore = entry.riskLevel === 'crash_risk' ? 2 : entry.riskLevel === 'engine_constraint' ? 1 : 0;
            return { entry, index, score: topicScore + elementTypeScore + tokenScore + riskScore };
        })
        .filter(item => topic === 'all' || item.score > 0)
        .sort((left, right) => right.score - left.score || left.index - right.index)
        .slice(0, limit)
        .map(({ entry }) => entry);

    const criticalSafetyRules = ENTRIES
        .filter(entry => entry.riskLevel === 'crash_risk')
        .map(entry => ({
            id: entry.id,
            title: entry.title,
            summary: entry.summary,
            safePatterns: entry.safePatterns,
            unsafePatterns: entry.unsafePatterns,
            riskLevel: entry.riskLevel,
            evidence: entry.evidence,
            implementation: entry.implementation,
        }));

    return {
        status: 'ready',
        scope: 'stellaris_interface',
        version: INTERFACE_KNOWLEDGE_VERSION,
        topic,
        query: query || undefined,
        elementType: elementType || undefined,
        source: SOURCE,
        engineGuidance: {
            versioned: true,
            gameVersion: SOURCE.gameVersion,
            criticalSafetyRules,
            entries: ranked,
            instruction: 'Never delete, rename, reparent or clamp engine-bound controls merely because their coordinates are off-canvas or their names look unused.',
        },
        repoImplementation: {
            status: 'partial',
            parser: 'packages/cwtools-shared/src/editors/guiParser.ts',
            layout: 'client/webview/guiLayout.ts',
            preview: 'client/webview/guiPreview.ts and guiVisuals.ts',
            editorTool: 'gui_draft edits one element position/size plus whitelisted scalar properties through a bounded transaction and requires an explicit write grant.',
            knownLimits: [
                'Static preview does not execute engine click effects, scripted GUI callbacks or arbitrary runtime animations.',
                'Text metrics, localization interpolation and some shader-specific visuals are approximations.',
                'Resolution overrides are applied from the editor preview screen size and UI scale, not from the game client.',
                'The MCP server cannot launch the game client to verify runtime contract behavior.',
            ],
        },
        projectGraph: {
            available: false,
            hint: 'Use query_workspace_index with source="gui" (and includeAssetChain for sprite targets) or explore_pdx_project for current project GUI facts.',
        },
        vanillaContract: {
            available: false,
            hint: 'Use query_workspace_index with origin="vanilla" source="gui" or explore_pdx_project on the vanilla GUI file for current-version structure.',
        },
        unresolved: [
            'Engine-bound control lookup and click callbacks require runtime evidence.',
            'Effect identifiers resolved through scripted GUI or generated button effects still require current-version script evidence and an in-game check.',
            'Font shaping and language-specific text extents remain outside a static parser.',
        ],
        requiredNextChecks: [
            'Read the complete current project or vanilla parent GUI block before editing.',
            'Verify every .gui to GFX_* to .gfx reference against current project and vanilla evidence.',
            'Check element-specific sizing, margin, resolution and layout rules before changing coordinates.',
            'Use gui_draft only for supported position/size or whitelisted scalar property changes; use a broader transactional writer for block/child changes and validate afterward.',
            'Run fresh diagnostics after writing and capture the GUI preview; engine-bound contracts still require an in-game check.',
        ],
    };
}
