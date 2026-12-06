import { useReducedMotion } from 'motion/react';
import type { Transition } from 'motion/react';

/** 物理按压弹簧：用于按钮微按、复选框、下拉展开 */
export const SPRING_PRESS = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 32,
  mass: 0.7,
};

/** 布局变形弹簧：用于弹窗高度变形、滑块位移、胶囊重排 */
export const SPRING_LAYOUT = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 34,
  mass: 0.8,
};

/** 弹层与面板弹簧：用于模态框、命令面板、灵动岛出入 */
export const SPRING_SHEET = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 34,
  mass: 0.85,
};

/** 指数感自然缓出曲线 */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const;

/** 无障碍减弱动效时的零时长过渡 */
export const INSTANT_TRANSITION: Transition = { duration: 0 };

/** 统一封装减弱动效偏好，确保全部物理动画遵循系统设置 */
export function useMotionSafe() {
  const reduced = Boolean(useReducedMotion());

  const pick = <T extends Transition>(transition: T): Transition =>
    reduced ? INSTANT_TRANSITION : transition;

  const easeOut = (duration = 0.22): Transition =>
    reduced ? INSTANT_TRANSITION : { duration, ease: EASE_OUT };

  return {
    reduced,
    pick,
    easeOut,
    springPress: reduced ? INSTANT_TRANSITION : SPRING_PRESS,
    springLayout: reduced ? INSTANT_TRANSITION : SPRING_LAYOUT,
    springSheet: reduced ? INSTANT_TRANSITION : SPRING_SHEET,
  };
}
