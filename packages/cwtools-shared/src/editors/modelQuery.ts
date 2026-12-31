import { parsePdxAnim, parsePdxMesh } from './pdxMeshParser';
import { parseAssetFile, parseGfxFile, type EntityDefinition, type MeshDefinition } from './entityAssetParser';
import { parseAnimationStateMachine, type AnimationStateMachine, type AnimationStateMachineTransition } from './animationStateMachineParser';

const MAX_LIMIT = 50;

function limitOf(value?: number): number {
    return Math.max(1, Math.min(MAX_LIMIT, Math.floor(value ?? 25)));
}

function matches(name: string | undefined, wanted?: string): boolean {
    return !wanted || name?.toLowerCase() === wanted;
}

export interface ModelAssetQueryOptions {
    name?: string;
    limit?: number;
}

export interface ModelAssetQueryResult {
    file: string;
    kind: 'entity_asset' | 'entity_gfx' | 'animation_state_machine' | 'unknown';
    totalEntityCount: number;
    totalMeshCount: number;
    totalAnimationCount: number;
    returnedEntityCount: number;
    returnedMeshCount: number;
    returnedAnimationCount: number;
    truncated: boolean;
    entities: EntityDefinition[];
    meshes: MeshDefinition[];
    animations: Array<{ name: string; file: string }>;
    stateMachine?: AnimationStateMachine;
    stateMachineSummary?: {
        behavioralStateCount: number;
        timelineCount: number;
        transitionCount: number;
        animations: string[];
    };
    diagnostics: Array<{ message: string; line: number; severity: 'error' | 'warning' }>;
}

/** Pure text query for model `.asset`, model `.gfx`, and `.animsm` sidecars. */
export function queryModelAssetText(
    text: string,
    file: string,
    options: ModelAssetQueryOptions = {},
): ModelAssetQueryResult {
    const limit = limitOf(options.limit);
    const wanted = options.name?.trim().toLowerCase();
    const lower = file.toLowerCase();
    const isAnimSm = lower.endsWith('.animsm');
    const isGfx = lower.endsWith('.gfx');
    const base: ModelAssetQueryResult = {
        file,
        kind: 'unknown',
        totalEntityCount: 0, totalMeshCount: 0, totalAnimationCount: 0,
        returnedEntityCount: 0, returnedMeshCount: 0, returnedAnimationCount: 0,
        truncated: false, entities: [], meshes: [], animations: [], diagnostics: [],
    };
    if (isAnimSm) {
        const stateMachine = parseAnimationStateMachine(text);
        if (wanted) {
            stateMachine.behavioralStates = stateMachine.behavioralStates.filter(state => matches(state.name, wanted));
            const referenced = new Set(stateMachine.behavioralStates.flatMap(state => state.timelines));
            stateMachine.timelines = stateMachine.timelines.filter(timeline =>
                matches(timeline.name, wanted) || matches(timeline.animation, wanted) || referenced.has(timeline.name));
            stateMachine.events = stateMachine.events.filter(event =>
                matches(event.name, wanted) || matches(event.behavioralState, wanted));
        }
        const transitions = stateMachine.events.length +
            stateMachine.behavioralStates.reduce((count, state) => count + state.transitions.length, 0);
        return {
            ...base,
            kind: 'animation_state_machine',
            stateMachine,
            stateMachineSummary: {
                behavioralStateCount: stateMachine.behavioralStates.length,
                timelineCount: stateMachine.timelines.length,
                transitionCount: transitions,
                animations: stateMachine.timelines.flatMap(timeline => timeline.animation ? [timeline.animation] : []),
            },
            diagnostics: stateMachine.diagnostics,
        };
    }
    if (isGfx) {
        const meshes = parseGfxFile(text);
        const filtered = meshes.filter(mesh => !wanted || matches(mesh.name, wanted));
        return {
            ...base,
            kind: 'entity_gfx',
            totalMeshCount: meshes.length,
            returnedMeshCount: Math.min(filtered.length, limit),
            meshes: filtered.slice(0, limit),
            truncated: filtered.length > limit,
        };
    }
    if (lower.endsWith('.asset')) {
        const parsed = parseAssetFile(text, file);
        const entities = parsed.entities.filter(entity => matches(entity.name, wanted));
        const animations = Object.entries(parsed.animations)
            .filter(([name]) => !wanted || matches(name, wanted))
            .map(([name, target]) => ({ name, file: target }));
        const entityPage = entities.slice(0, limit);
        const animationPage = animations.slice(0, limit);
        return {
            ...base,
            kind: 'entity_asset',
            totalEntityCount: parsed.entities.length,
            totalAnimationCount: animations.length,
            returnedEntityCount: entityPage.length,
            returnedAnimationCount: animationPage.length,
            entities: entityPage,
            animations: animationPage,
            truncated: entities.length > limit || animations.length > limit,
        };
    }
    return base;
}

export interface MeshBinarySummary {
    file: string;
    kind: 'mesh';
    shapeCount: number;
    submeshCount: number;
    bones: number;
    locators: number;
    vertices: number;
    triangles: number;
    returnedSubmeshCount: number;
    returnedLocatorCount: number;
    submeshes: Array<{
        name: string;
        lod: number;
        vertices: number;
        triangles: number;
        uvSets: number;
        skinned: boolean;
        material: { shader: string; diffuse?: string; normal?: string; specular?: string };
    }>;
    locatorsOut: Array<{ name: string; position: [number, number, number]; parentBone?: string }>;
    boneNames: string[];
    truncated: boolean;
}

export function queryMeshBinary(buffer: ArrayBuffer, file: string, options: ModelAssetQueryOptions = {}): MeshBinarySummary {
    const parsed = parsePdxMesh(buffer);
    const limit = limitOf(options.limit);
    const wanted = options.name?.trim().toLowerCase();
    let submeshCount = 0, boneCount = 0, vertices = 0, triangles = 0;
    const submeshes: MeshBinarySummary['submeshes'] = [];
    const boneNames: string[] = [];
    const seenBones = new Set<string>();
    for (const shape of parsed.shapes) {
        boneCount += shape.skeleton.length;
        for (const bone of shape.skeleton) {
            if (boneNames.length < limit && !seenBones.has(bone.name)) {
                seenBones.add(bone.name);
                boneNames.push(bone.name);
            }
        }
        for (const submesh of shape.meshes) {
            submeshCount++;
            const vertexCount = submesh.positions.length / 3;
            const triangleCount = submesh.indices.length / 3;
            vertices += vertexCount;
            triangles += triangleCount;
            if (submeshes.length < limit && matches(submesh.name, wanted)) {
                submeshes.push({
                    name: submesh.name,
                    lod: shape.lod,
                    vertices: vertexCount,
                    triangles: triangleCount,
                    uvSets: submesh.uvs.length,
                    skinned: !!submesh.skin,
                    material: {
                        shader: submesh.material.shader,
                        diffuse: submesh.material.diffuse,
                        normal: submesh.material.normal,
                        specular: submesh.material.specular,
                    },
                });
            }
        }
    }
    const matchedLocators = parsed.locators.filter(locator => matches(locator.name, wanted));
    return {
        file, kind: 'mesh',
        shapeCount: parsed.shapes.length, submeshCount, bones: boneCount, locators: parsed.locators.length,
        vertices, triangles,
        returnedSubmeshCount: submeshes.length,
        returnedLocatorCount: Math.min(matchedLocators.length, limit),
        submeshes,
        locatorsOut: matchedLocators.slice(0, limit).map(locator => ({
            name: locator.name, position: locator.position, parentBone: locator.parentBone,
        })),
        boneNames,
        truncated: submeshCount > submeshes.length || parsed.locators.length > limit,
    };
}

export interface AnimationBinarySummary {
    file: string;
    kind: 'animation';
    fps: number;
    sampleCount: number;
    boneCount: number;
    returnedBoneCount: number;
    bones: Array<{ name: string; animatedChannels: string }>;
    truncated: boolean;
}

export function queryAnimationBinary(buffer: ArrayBuffer, file: string, options: ModelAssetQueryOptions = {}): AnimationBinarySummary {
    const parsed = parsePdxAnim(buffer);
    const limit = limitOf(options.limit);
    const wanted = options.name?.trim().toLowerCase();
    const matched = parsed.bones.filter(bone => matches(bone.name, wanted));
    return {
        file, kind: 'animation', fps: parsed.fps, sampleCount: parsed.sampleCount, boneCount: parsed.boneCount,
        returnedBoneCount: Math.min(matched.length, limit),
        bones: matched.slice(0, limit).map(bone => ({ name: bone.name, animatedChannels: bone.animatedChannels })),
        truncated: matched.length > limit,
    };
}
