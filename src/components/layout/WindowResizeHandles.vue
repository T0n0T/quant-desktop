<script setup lang="ts">
// 无边框窗口的四边与四角缩放热区（非最大化时挂载）。
//
// Windows 下 decorations:false 会失去标准缩放边框，Linux X11/Wayland 亦需要
// 显式调用 startResizeDragging；把顶部热区右侧让出 132px（3×44px）给窗口按钮，
// 保证屏幕右上角关闭按钮可直接命中（费茨定律）。
import { startResize, type WindowResizeDirection } from '@/composables/useWindowChrome';

function onEdgeMouseDown(e: MouseEvent, dir: WindowResizeDirection) {
  if (e.button !== 0) return;
  e.preventDefault();
  void startResize(dir);
}
</script>

<template>
  <div class="resize-handles" aria-hidden="true">
    <div class="rh rh-n" @mousedown="onEdgeMouseDown($event, 'North')"></div>
    <div class="rh rh-s" @mousedown="onEdgeMouseDown($event, 'South')"></div>
    <div class="rh rh-w" @mousedown="onEdgeMouseDown($event, 'West')"></div>
    <div class="rh rh-e" @mousedown="onEdgeMouseDown($event, 'East')"></div>
    <div class="rh rh-nw" @mousedown="onEdgeMouseDown($event, 'NorthWest')"></div>
    <div class="rh rh-sw" @mousedown="onEdgeMouseDown($event, 'SouthWest')"></div>
    <div class="rh rh-se" @mousedown="onEdgeMouseDown($event, 'SouthEast')"></div>
  </div>
</template>

<style scoped>
.resize-handles {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 900;
}

.rh {
  position: absolute;
  pointer-events: auto;
}

/* 顶部避开右上角 132px（最小化/最大化/关闭按钮组），防止挡住窗口控制按钮 */
.rh-n {
  top: 0;
  left: 7px;
  right: 132px;
  height: 3px;
  cursor: ns-resize;
}
.rh-s {
  bottom: 0;
  left: 7px;
  right: 7px;
  height: 4px;
  cursor: ns-resize;
}
.rh-w {
  top: 7px;
  bottom: 7px;
  left: 0;
  width: 4px;
  cursor: ew-resize;
}
.rh-e {
  top: 38px;
  bottom: 7px;
  right: 0;
  width: 4px;
  cursor: ew-resize;
}

.rh-nw {
  top: 0;
  left: 0;
  width: 7px;
  height: 7px;
  cursor: nwse-resize;
}
.rh-sw {
  bottom: 0;
  left: 0;
  width: 7px;
  height: 7px;
  cursor: nesw-resize;
}
.rh-se {
  bottom: 0;
  right: 0;
  width: 7px;
  height: 7px;
  cursor: nwse-resize;
}
</style>
