// One set of driving intentions per player, written by the on-screen buttons
// and read by the race alongside the keyboard. Gameplay never asks where the
// input came from.

export const input = {
  p1: { left: false, right: false },
  p2: { left: false, right: false }
};

export function resetInput() {
  input.p1.left = false;
  input.p1.right = false;
  input.p2.left = false;
  input.p2.right = false;
}
