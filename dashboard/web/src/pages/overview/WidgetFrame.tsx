import type { DragEvent, ReactNode } from "react";
import { Icon } from "../../components/Icon";
import type { WidgetId, WidgetSetting } from "../../preferences";

export const WIDGET_TITLES: Record<WidgetId, string> = {
  summary: "Summary",
  throughput: "Throughput",
  storage: "Storage used",
  types: "Keys by type",
  expiring: "Expiring soon",
  namespaces: "Keys by namespace",
  cache: "Cache",
  activity: "Activity since start",
  ratelimits: "Rate limits",
  connect: "Connect an app"
};

export type Move = "up" | "down";

/** A widget's place in the grid. While editing it also carries the controls that move, resize and hide it. */
export function WidgetFrame({ setting, editing, first, last, onMove, onWidth, onHide, onDropWidget, children }: {
  setting: WidgetSetting;
  editing: boolean;
  first: boolean;
  last: boolean;
  onMove: (move: Move) => void;
  onWidth: () => void;
  onHide: () => void;
  onDropWidget: (dragged: string) => void;
  children: ReactNode;
}) {
  const title = WIDGET_TITLES[setting.id];
  const drag = editing ? {
    draggable: true,
    onDragStart: (event: DragEvent) => { event.dataTransfer.setData("text/plain", setting.id); event.dataTransfer.effectAllowed = "move"; },
    onDragOver: (event: DragEvent) => event.preventDefault(),
    onDrop: (event: DragEvent) => { event.preventDefault(); onDropWidget(event.dataTransfer.getData("text/plain")); }
  } : {};
  return (
    <div className={`widget ${setting.width}${editing ? " editing" : ""}`} data-widget={setting.id} {...drag}>
      {editing && (
        <div className="widget-tools" role="group" aria-label={`Arrange ${title}`}>
          <span className="widget-grip"><Icon name="grip" /><span>{title}</span></span>
          <button type="button" className="ghost small-button" data-move="up" aria-label={`Move ${title} up`} disabled={first} onClick={() => onMove("up")}><Icon name="up" size={15} /></button>
          <button type="button" className="ghost small-button" data-move="down" aria-label={`Move ${title} down`} disabled={last} onClick={() => onMove("down")}><Icon name="down" size={15} /></button>
          <button type="button" className="ghost small-button" aria-label={`Make ${title} ${setting.width === "full" ? "half" : "full"} width`} onClick={onWidth}>{setting.width === "full" ? "Half width" : "Full width"}</button>
          <button type="button" className="ghost small-button" aria-label={`Hide ${title}`} onClick={onHide}>Hide</button>
        </div>
      )}
      {children}
    </div>
  );
}
