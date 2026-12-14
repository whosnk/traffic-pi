import { useId, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
import { resolveHighwayHighlights, type CongestionEvent, type HighwayGisFeatureRef, type HighwaySegmentIndex } from "@/lib/highway-analysis";
import styles from "./HighwayAnalysisWorkspace.module.css";
import detection from "./HighwayEventDetection.module.css";
import review from "./HighwayReviewPages.module.css";
import { HighwayGisMap } from "./HighwayGisMap";
import { HighwayTopologyView } from "./HighwayTopologyView";

const icons = {
  list: "M9 6h11M9 12h11M9 18h11M4 6h1m-1 6h1m-1 6h1",
  network: "m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15",
  event: "M12 8v5m0 4h.01M10.3 4.9l-8 13.4A1.7 1.7 0 0 0 3.8 21h16.4a1.7 1.7 0 0 0 1.5-2.7l-8-13.4a2 2 0 0 0-3.4 0Z",
  road: "M9 3 5 21M15 3l4 18M12 4v3m0 4v2m0 4v3",
  time: "M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  queue: "M4 7h16M4 12h12M4 17h8",
  factors: "M5 4v16m7-16v16m7-16v16M3 8h4m3 8h4m3-6h4",
  details: "M6 3h9l4 4v14H6V3Zm8 0v5h5m-9 5h5m-5 4h5",
  evidence: "M3 6h18v13H3V6Zm7 3 5 3.5-5 3.5V9Z",
  task: "M9 5H5v16h14V5h-4m-6-2h6v4H9V3Zm0 11 2 2 4-5",
  location: "M19 10c0 5-7 10-7 10s-7-5-7-10a7 7 0 1 1 14 0Zm-4 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  extent: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M9 12h6m-3-3v6",
  link: "m10 14 4-4m-6 6-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m5-1 1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0",
  diagnosis: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0Zm-2 4 6 6m-13-10h6m-3-3v6",
  result: "M5 4h14v16H5V4Zm3 8 2 2 5-5",
  flow: "M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4",
  merge: "M4 19h4a4 4 0 0 0 4-4V5m-4 4 4-4 4 4m1 10h3",
  ramp: "M5 4v16m5 0v-6a5 5 0 0 1 5-5h5m-3-3 3 3-3 3",
  wave: "M3 12h3l3-6 5 12 3-6h4",
};

type IconName = keyof typeof icons;
type Card = { title: string; icon: IconName };

function eventInterval(event: CongestionEvent) {
  return [event.startLocation, event.endLocation].filter(Boolean).join(" 至 ");
}

const metrics: (Card & { value: (event: CongestionEvent) => string | undefined })[] = [
  { title: "事件类型", icon: "event", value: event => event.eventType },
  { title: "发生时间", icon: "time", value: event => event.occurredAt },
  { title: "影响区间", icon: "road", value: eventInterval },
  { title: "拥堵持续时长", icon: "time", value: event => event.durationSeconds === undefined ? undefined : `${event.durationSeconds} 秒` },
  { title: "最大排队长度", icon: "queue", value: event => event.maxQueueLength === undefined ? undefined : [event.maxQueueLength, event.maxQueueLengthUnit].filter(value => value !== undefined).join(" ") },
];

function CardHeading({ title, icon, level: Heading = "h3" }: Card & { level?: "h3" | "h4" | "h5" }) {
  return (
    <Heading className={styles.cardHeading}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d={icons[icon]} />
      </svg>
      {title}
    </Heading>
  );
}

function DisplayCard({ title, icon }: Card) {
  return (
    <section className={styles.card}>
      <CardHeading title={title} icon={icon} level="h4" />
      <div className={styles.cardBody} />
    </section>
  );
}

function HighwayEventList({ events, selectedEventId, onSelect }: {
  events: readonly CongestionEvent[];
  selectedEventId?: string;
  onSelect: (eventId: string) => void;
}) {
  return (
    <section className={`${styles.card} ${styles.eventCard}`}>
      <CardHeading title="事件列表" icon="list" />
      <div className={styles.eventColumns} aria-hidden="true">
        <span>路段区间</span>
        <span>事件类型</span>
      </div>
      {events.length === 0 ? <p className={styles.eventEmpty}>暂无历史拥堵事件</p> : (
        <ul className={styles.eventRows} aria-label="历史拥堵事件">
          {events.map(event => (
            <li key={event.eventId}>
              <button type="button" aria-pressed={event.eventId === selectedEventId} onClick={() => onSelect(event.eventId)}>
                <span>{eventInterval(event)}</span>
                <span>{event.eventType}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const networkViews = [
  { key: "gis", label: "GIS 实际路网" },
  { key: "topology", label: "建模路网拓扑" },
] as const;

type HighwayViewContext = {
  active: boolean;
  selectedEventId?: string;
  roadSegmentIds: readonly string[];
};

export interface HighwayHomeProps {
  events?: readonly CongestionEvent[];
  segmentIndex?: HighwaySegmentIndex;
  // Highlight props are the complete desired set. Apply them to the existing scene.
  GisView?: ComponentType<HighwayViewContext & { highlightedFeatures: readonly HighwayGisFeatureRef[] }>;
  TopologyView?: ComponentType<HighwayViewContext & { highlightedEdgeIds: readonly string[]; highlightedNodeIds: readonly string[] }>;
}

function HighwayNetwork({ selectedEventId, highlights, GisView, TopologyView, heading }: Pick<HighwayHomeProps, "GisView" | "TopologyView"> & {
  selectedEventId?: string;
  highlights?: ReturnType<typeof resolveHighwayHighlights>;
  heading?: string;
}) {
  const [active, setActive] = useState(0);
  const id = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = networkViews.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = index === 0 ? last : index - 1; break;
      case "ArrowRight": next = index === last ? 0 : index + 1; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <section className={`${styles.card} ${styles.networkCard}`}>
      <CardHeading title={heading ?? "路网运行"} icon="network" level={heading ? "h4" : "h3"} />
      <div className={styles.networkTabs} role="tablist" aria-label="路网展示方式">
        {networkViews.map(({ key, label }, index) => (
          <button
            key={key}
            ref={node => { tabRefs.current[index] = node; }}
            id={`${id}-${key}-tab`}
            type="button"
            role="tab"
            tabIndex={active === index ? 0 : -1}
            aria-selected={active === index}
            aria-controls={`${id}-${key}-view`}
            onClick={() => setActive(index)}
            onKeyDown={event => handleTabKey(event, index)}
          >
            {label}
          </button>
        ))}
      </div>
      {networkViews.map(({ key }, index) => (
        <div
          key={key}
          className={key === "gis" && GisView === HighwayGisMap ? `${styles.cardBody} ${styles.gisPanel}` : styles.cardBody}
          style={key === "topology" && TopologyView === HighwayTopologyView ? { position: "relative" } : undefined}
          id={`${id}-${key}-view`}
          role="tabpanel"
          aria-labelledby={`${id}-${key}-tab`}
          hidden={active !== index}
          tabIndex={0}
        >
          {key === "gis" && GisView && highlights && <GisView
            active={active === index}
            selectedEventId={selectedEventId}
            roadSegmentIds={highlights.roadSegmentIds}
            highlightedFeatures={highlights.gisFeatures}
          />}
          {key === "topology" && TopologyView && highlights && <TopologyView
            active={active === index}
            selectedEventId={selectedEventId}
            roadSegmentIds={highlights.roadSegmentIds}
            highlightedEdgeIds={highlights.topologyEdgeIds}
            highlightedNodeIds={highlights.topologyNodeIds}
          />}
        </div>
      ))}
    </section>
  );
}

function HighwayMetricCard({ metric, event }: { metric: typeof metrics[number]; event?: CongestionEvent }) {
  return (
    <div role="listitem" className={styles.card}>
      <CardHeading title={metric.title} icon={metric.icon} />
      <div className={`${styles.cardBody} ${styles.metricValue}`}>{event && metric.value(event)}</div>
    </div>
  );
}

export function HighwayHome({ events = [], segmentIndex, GisView = HighwayGisMap, TopologyView = HighwayTopologyView }: HighwayHomeProps) {
  const [selectedEventId, setSelectedEventId] = useState<string>();
  const selectedEvent = events.find(event => event.eventId === selectedEventId);
  const segmentIds = selectedEvent?.affectedRoadSegmentIds;
  const highlights = useMemo(() => resolveHighwayHighlights(segmentIds ?? [], segmentIndex), [segmentIds, segmentIndex]);
  return (
    <div className={styles.home}>
      <div className={styles.overview}>
        <HighwayEventList events={events} selectedEventId={selectedEvent?.eventId} onSelect={eventId => {
          setSelectedEventId(current => current === eventId ? undefined : eventId);
        }} />
        <HighwayNetwork selectedEventId={selectedEvent?.eventId} highlights={highlights} GisView={GisView} TopologyView={TopologyView} />
      </div>
      <div className={styles.metrics} role="list" aria-label="研判指标">
        <HighwayMetricCard metric={metrics[0]} event={selectedEvent} />
        <div className={styles.metricGroup} role="presentation">
          {metrics.slice(1).map(metric => <HighwayMetricCard key={metric.title} metric={metric} event={selectedEvent} />)}
        </div>
      </div>
    </div>
  );
}

const eventColumns = ["事件编号", "路段区间", "事件类型", "发生时间"];
const eventDetails = ["事件编号", "事件类型", "发生时间", "影响区间", "事件持续时长", "最大排队长度"];
const recognitionFields = ["事件类型", "识别结果", "置信度", "证据说明"];

function DetectionFields({ fields }: { fields: readonly string[] }) {
  return (
    <dl className={detection.fields}>
      {fields.map(field => (
        <div className={detection.field} key={field}>
          <dt>{field}</dt>
          <dd />
        </div>
      ))}
    </dl>
  );
}

export function HighwayEventDetection() {
  const id = useId();
  return (
    <section className={detection.layout} aria-labelledby={`${id}-title`}>
      <header className={detection.intro}>
        <h3 id={`${id}-title`}>拥堵事件检测</h3>
        <p>历史拥堵事件识别与证据管理</p>
      </header>

      <section className={`${styles.card} ${detection.card}`}>
        <CardHeading title="历史事件查询" icon="time" level="h4" />
        <form className={detection.query} aria-label="历史事件查询" onSubmit={event => event.preventDefault()}>
          <fieldset className={detection.dateRange}>
            <legend>时间范围</legend>
            <div>
              <input type="date" aria-label="开始日期" />
              <span>至</span>
              <input type="date" aria-label="结束日期" />
            </div>
          </fieldset>
          <label>
            路段范围
            <input type="text" />
          </label>
          <label>
            事件类型
            <input type="text" />
          </label>
          <div className={detection.queryActions}>
            <button type="submit" disabled>查询</button>
            <button type="reset">重置</button>
          </div>
        </form>
      </section>

      <div className={detection.events}>
        <section className={`${styles.card} ${detection.card}`}>
          <CardHeading title="历史事件列表" icon="list" level="h4" />
          <table className={detection.table} aria-label="历史事件列表">
            <thead>
              <tr>{eventColumns.map(column => <th scope="col" key={column}>{column}</th>)}</tr>
            </thead>
            <tbody />
          </table>
          <div className={styles.cardBody} />
        </section>
        <section className={`${styles.card} ${detection.card}`}>
          <CardHeading title="事件详情" icon="details" level="h4" />
          <DetectionFields fields={eventDetails} />
        </section>
      </div>

      <div className={detection.evidence}>
        <section className={`${styles.card} ${detection.card}`}>
          <CardHeading title="视频证据" icon="evidence" level="h4" />
          <div className={styles.cardBody} />
        </section>
        <section className={`${styles.card} ${detection.card}`}>
          <CardHeading title="事件识别信息" icon="diagnosis" level="h4" />
          <DetectionFields fields={recognitionFields} />
        </section>
      </div>
    </section>
  );
}

const tracingTaskFields: readonly Card[] = [
  { title: "分析时间范围", icon: "time" },
  { title: "任务状态", icon: "task" },
];

const causeTaskFields: readonly Card[] = [
  { title: "分析任务状态", icon: "task" },
  { title: "关联事件信息", icon: "link" },
];

const causeFactors: readonly Card[] = [
  { title: "交通流运行特征", icon: "flow" },
  { title: "事故及车辆占道", icon: "event" },
  { title: "车辆排队情况", icon: "queue" },
  { title: "车道变更与汇入汇出", icon: "merge" },
  { title: "匝道运行情况", icon: "ramp" },
  { title: "拥堵波传播特征", icon: "wave" },
];

function AnalysisTask({ fields }: { fields: readonly Card[] }) {
  return (
    <section className={styles.card}>
      <CardHeading title="分析任务" icon="task" level="h4" />
      <div className={review.taskFields}>
        <div className={styles.card}>
          <CardHeading title="历史事件选择" icon="list" level="h5" />
          <div className={review.taskValue}>
            <select aria-label="历史事件选择" disabled><option value="" /></select>
          </div>
        </div>
        {fields.map(field => (
          <div className={styles.card} key={field.title}>
            <CardHeading {...field} level="h5" />
            <div className={review.taskValue} />
          </div>
        ))}
      </div>
    </section>
  );
}

export function HighwayCongestionTracing() {
  const id = useId();
  return (
    <section className={`${review.layout} ${review.tracing}`} aria-labelledby={id}>
      <header className={review.intro}>
        <h3 id={id}>拥堵溯源分析</h3>
        <p>拥堵源头定位与传播路径分析</p>
      </header>
      <AnalysisTask fields={tracingTaskFields} />
      <div className={review.tracingCore}>
        <HighwayNetwork heading="拥堵传播路径" />
        <DisplayCard title="拥堵源头定位" icon="location" />
      </div>
      <div className={review.pair}>
        <DisplayCard title="拥堵传播过程" icon="time" />
        <DisplayCard title="拥堵影响范围" icon="extent" />
      </div>
      <DisplayCard title="溯源分析结论" icon="result" />
    </section>
  );
}

export function HighwayCauseAnalysis() {
  const id = useId();
  return (
    <section className={`${review.layout} ${review.cause}`} aria-labelledby={id}>
      <header className={review.intro}>
        <h3 id={id}>拥堵成因分析</h3>
        <p>多因素关联分析与拥堵成因诊断</p>
      </header>
      <AnalysisTask fields={causeTaskFields} />
      <div className={review.factors}>
        {causeFactors.map(factor => <DisplayCard {...factor} key={factor.title} />)}
      </div>
      <div className={review.pair}>
        <DisplayCard title="多源证据关联" icon="link" />
        <DisplayCard title="拥堵成因诊断" icon="diagnosis" />
      </div>
      <DisplayCard title="综合研判结论" icon="details" />
    </section>
  );
}
