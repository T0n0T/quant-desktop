// src/charts/paneLegendPrimitive.ts
// 轻量级 lightweight-charts v5 Series Primitive：在对应副图窗格左上角绘制实时联动指标读数。
// 随中线拖拽调高、窗口缩放、十字线移动与主题切换自动贴合各自窗格，不占额外外部布局高度。

import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';

export interface PaneLegendSegment {
  text: string;
  color: string;
  bold?: boolean;
  /** 与前一段的间距（px），默认 6；键值紧贴时可传 3 */
  gap?: number;
}

class PaneLegendRenderer implements IPrimitivePaneRenderer {
  constructor(
    private readonly segments: readonly PaneLegendSegment[],
    private readonly bgColor: string,
  ) {}

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this.segments.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      if (mediaSize.width <= 16 || mediaSize.height <= 12) return;
      ctx.save();
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      const padX = 5;
      const startX = 6;
      const topY = 3;
      const pillHeight = 16;
      const centerY = topY + pillHeight / 2;
      const maxX = mediaSize.width - 6;

      // 先测量可见片段总宽，绘制半透明底板防止被高柱/曲线遮挡文字
      const measured: { seg: PaneLegendSegment; x: number; w: number; font: string }[] = [];
      let cursorX = startX + padX;
      for (let i = 0; i < this.segments.length; i += 1) {
        const seg = this.segments[i];
        const font = `${seg.bold ? 600 : 500} 10.5px "JetBrains Mono", "Cascadia Code", "Consolas", monospace`;
        ctx.font = font;
        const gap = i === 0 ? 0 : (seg.gap ?? 6);
        const w = ctx.measureText(seg.text).width;
        if (cursorX + gap + w + padX > maxX) break;
        cursorX += gap;
        measured.push({ seg, x: cursorX, w, font });
        cursorX += w;
      }

      if (measured.length === 0) {
        ctx.restore();
        return;
      }

      const pillWidth = Math.min(maxX - startX, cursorX - startX + padX);
      ctx.fillStyle = this.bgColor;
      ctx.beginPath();
      ctx.roundRect(startX, topY, pillWidth, pillHeight, 3);
      ctx.fill();

      for (const item of measured) {
        ctx.font = item.font;
        ctx.fillStyle = item.seg.color;
        ctx.fillText(item.seg.text, item.x, centerY);
      }

      ctx.restore();
    });
  }
}

class PaneLegendView implements IPrimitivePaneView {
  private segments: PaneLegendSegment[] = [];
  private bgColor = 'rgba(0, 0, 0, 0.72)';

  update(segments: PaneLegendSegment[], bgColor: string): void {
    this.segments = segments;
    this.bgColor = bgColor;
  }

  zOrder(): 'top' {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer {
    return new PaneLegendRenderer(this.segments, this.bgColor);
  }
}

export class PaneLegendPrimitive implements ISeriesPrimitive<Time> {
  private requestUpdate: (() => void) | null = null;
  private readonly view = new PaneLegendView();
  private readonly views: readonly IPrimitivePaneView[] = [this.view];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  setContent(segments: PaneLegendSegment[], bgColor: string): void {
    this.view.update(segments, bgColor);
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }
}
