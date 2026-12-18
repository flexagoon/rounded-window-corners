/** @file Binds the actual corner rounding shader to the windows. */

import type {Bounds, RoundedCornerSettings} from '../utils/types.js';

import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import {readShader} from '../utils/file.js';
import {getPref} from '../utils/settings.js';

const [declarations, code] = await readShader(
    import.meta.url,
    'shader/rounded_corners.frag',
);

/** Moves bounds `[x1, y1, x2, y2]` so that `(x, y)` becomes the origin. */
function shiftBounds(bounds: number[], x: number, y: number) {
    return [bounds[0] - x, bounds[1] - y, bounds[2] - x, bounds[3] - y];
}

/**
 * The offscreen texture's rectangle `[x, y, width, height]` in actor
 * coordinates, as `_clutter_actor_box_enlarge_for_effects()` in mutter
 * computes it from the paint volume: the far edges are rounded up past a
 * 0.75px margin and the size is the rounded volume size plus 3px.
 */
function textureRect(volume: Clutter.PaintVolume) {
    const origin = volume.get_origin();
    const width = Math.round(volume.get_width()) + 3;
    const height = Math.round(volume.get_height()) + 3;
    const x = Math.ceil(origin.x + volume.get_width() + 0.75) - width;
    const y = Math.ceil(origin.y + volume.get_height() + 0.75) - height;
    return [x, y, width, height];
}

export const RoundedCornersEffect = GObject.registerClass(
    {},
    class Effect extends Clutter.ShaderEffect {
        /** Bounds in actor coordinates, from the last `updateUniforms`. */
        #bounds: number[] = [0, 0, 0, 0];
        #borderedAreaBounds: number[] = [0, 0, 0, 0];
        /** Texture origin and size last sent to the shader. */
        #mapping = '';

        vfunc_get_static_snippet() {
            const snippet = Cogl.Snippet.new(
                Cogl.SnippetHook.FRAGMENT,
                declarations,
                '',
            );
            snippet.set_post(code);
            return snippet;
        }

        /**
         * Update uniforms of the shader.
         * For more information, see the comments in the shader file.
         *
         * @param config - Rounded corners configuration
         * @param windowBounds - Bounds of the window without padding
         */
        updateUniforms(config: RoundedCornerSettings, windowBounds: Bounds) {
            const borderWidth = getPref('border-width');
            const borderColor = config.borderColor;

            const outerRadius = config.borderRadius;
            const {padding, smoothing} = config;

            const bounds = [
                windowBounds.x1 + padding.left,
                windowBounds.y1 + padding.top,
                windowBounds.x2 - padding.right,
                windowBounds.y2 - padding.bottom,
            ];

            const borderedAreaBounds = [
                bounds[0] + borderWidth,
                bounds[1] + borderWidth,
                bounds[2] - borderWidth,
                bounds[3] - borderWidth,
            ];

            let borderedAreaRadius = outerRadius - borderWidth;
            if (borderedAreaRadius < 0.001) {
                borderedAreaRadius = 0.0;
            }

            // Set again from the texture before it is painted (see
            // vfunc_paint_target).
            const pixelStep = [
                1 / this.actor.get_width(),
                1 / this.actor.get_height(),
            ];
            this.#bounds = bounds;
            this.#borderedAreaBounds = borderedAreaBounds;
            this.#mapping = '';

            let exponent = smoothing * 10 + 2;
            let radius = outerRadius * 0.5 * exponent;
            const maxRadius = Math.min(
                bounds[3] - bounds[0],
                bounds[4] - bounds[1],
            );
            if (radius > maxRadius) {
                exponent *= maxRadius / radius;
                radius = maxRadius;
            }
            borderedAreaRadius *= radius / outerRadius;

            this.set_uniform_float('bounds', 4, bounds);
            this.set_uniform_float('clipRadius', 1, [radius]);
            this.set_uniform_float('borderWidth', 1, [borderWidth]);
            this.set_uniform_float('borderColor', 4, borderColor);
            this.set_uniform_float('borderedAreaBounds', 4, borderedAreaBounds);
            this.set_uniform_float('borderedAreaClipRadius', 1, [
                borderedAreaRadius,
            ]);
            this.set_uniform_float('pixelStep', 2, pixelStep);
            this.set_uniform_float('exponent', 1, [exponent]);
            this.queue_repaint();
        }

        /**
         * The shader reads positions from the offscreen texture, which covers
         * the actor's paint volume rather than its allocation. They differ when
         * a client draws outside its main surface, as winit and libdecor do
         * with subsurfaces for their title bar and shadow, so the bounds are
         * moved into texture space here, right before the texture is drawn.
         *
         * Setting a uniform queues a repaint, so they are only set when the
         * texture's origin or size changes.
         */
        vfunc_paint_target(
            node: Clutter.PaintNode,
            paintContext: Clutter.PaintContext,
        ) {
            const volume = this.actor?.get_paint_volume();
            if (volume) {
                const [x, y, width, height] = textureRect(volume);
                const mapping = [x, y, width, height].join();
                if (mapping !== this.#mapping) {
                    this.#mapping = mapping;
                    this.set_uniform_float(
                        'bounds',
                        4,
                        shiftBounds(this.#bounds, x, y),
                    );
                    this.set_uniform_float(
                        'borderedAreaBounds',
                        4,
                        shiftBounds(this.#borderedAreaBounds, x, y),
                    );
                    this.set_uniform_float('pixelStep', 2, [
                        1 / width,
                        1 / height,
                    ]);
                }
            }
            super.vfunc_paint_target(node, paintContext);
        }
    },
);
