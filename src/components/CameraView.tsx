import React, { useState, useEffect, useRef } from 'react';
import { FiCamera, FiChevronDown, FiRefreshCw, FiX } from 'react-icons/fi';
import type { Ros } from 'roslib';
import './CameraView.css';
import './PanelSettings.css';
import TreePanelMenu from '../features/treePanel/components/TreePanelMenu';
import { useRuntimeConfig } from '../runtime/runtimeConfig';
import { buildCameraStreamUrl } from '../utils/cameraStreamUrl';
import { createUuid } from '../utils/uuid';
import {
  CAMERA_STREAM_PRESETS,
  CAMERA_STREAM_QUALITIES,
  DEFAULT_CAMERA_STREAM_QUALITY,
  probeCameraSourceSize,
  resolveCameraStreamParams,
  type CameraStreamQuality,
  type FrameSize,
} from '../utils/cameraStreamQuality';
import SafeCameraImage from './SafeCameraImage';
import SharedCameraImage from './SharedCameraImage';
import WebRtcCameraVideo from './WebRtcCameraVideo';
import WebRtcSourceSettings from './WebRtcSourceSettings';
import RosCameraImage from './RosCameraImage';
import type { CameraImageOptions } from '../utils/images/cameraImageOptions';
import { normalizeCameraImageOptions } from '../utils/images/cameraImageOptions';

const PANEL_RESIZE_SETTLE_MS = 300;

/** The stream container's size once it stops changing, so dragging a divider restarts nothing. */
function useSettledSize(element: HTMLElement | null): FrameSize | null {
  const [size, setSize] = useState<FrameSize | null>(null);
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(([entry]) => {
      clearTimeout(timer);
      const { width, height } = entry.contentRect;
      timer = setTimeout(() => {
        setSize(previous => (previous?.width === width && previous?.height === height ? previous : { width, height }));
      }, PANEL_RESIZE_SETTLE_MS);
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [element]);
  return size;
}

interface CameraViewProps {
  ros: Ros;
  cameraTopic: string; // e.g., /camera/image_raw
  streamType?: string; // Default mjpeg
  streamWidth?: number; // Optional
  streamHeight?: number; // Optional
  availableTopics: string[];
  onTopicChange: (newTopic: string) => void;
  selectId?: string;
  /** Stream preset; uncontrolled (starting at Auto) when no change handler is given. */
  streamQuality?: CameraStreamQuality;
  sourceOptions?: CameraImageOptions;
  onSourceOptionsChange?: (patch: CameraImageOptions) => void;
  onStreamQualityChange?: (quality: CameraStreamQuality) => void;
  onRefreshTopics?: () => Promise<boolean>;
  refreshingTopics?: boolean;
  topicsError?: string;
}

const CameraView: React.FC<CameraViewProps> = ({
  ros,
  cameraTopic,
  streamType = 'mjpeg',
  streamWidth,
  streamHeight,
  availableTopics,
  onTopicChange,
  selectId = 'camera-topic-select',
  streamQuality,
  sourceOptions,
  onSourceOptionsChange,
  onStreamQualityChange,
  onRefreshTopics,
  refreshingTopics = false,
  topicsError = '',
}) => {
  const { videoStreamBaseUrl } = useRuntimeConfig();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [localOptions, setLocalOptions] = useState<CameraImageOptions>({});
  const settings = normalizeCameraImageOptions(onSourceOptionsChange ? sourceOptions : localOptions, cameraTopic);
  const setOptions = (patch: CameraImageOptions) => {
    if (onSourceOptionsChange) onSourceOptionsChange(patch);
    else setLocalOptions(previous => ({ ...previous, ...patch }));
  };
  const imageSource = settings.imageSource;
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A state to wait out or act on, not a failure: shown in the placeholder style. */
  const [notice, setNotice] = useState<string | null>(null);
  const [streamRevision, setStreamRevision] = useState<string>();
  const refreshGeneration = useRef(0);
  const [localQuality, setLocalQuality] = useState<CameraStreamQuality>(streamQuality ?? DEFAULT_CAMERA_STREAM_QUALITY);
  const quality = onStreamQualityChange ? (streamQuality ?? DEFAULT_CAMERA_STREAM_QUALITY) : localQuality;
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const panelSize = useSettledSize(container);
  // undefined while the camera's frame size is being probed; null when it could not be read.
  const [source, setSource] = useState<{ key: string; size: FrameSize | null } | undefined>();
  const sourceKey = `${videoStreamBaseUrl}\n${cameraTopic}`;
  const isTopicLive = Boolean(ros && ros.isConnected && cameraTopic && availableTopics.includes(cameraTopic));
  const explicitSize = Boolean(streamWidth || streamHeight);
  const needsSourceSize = imageSource === 'stream' && !explicitSize && Boolean(CAMERA_STREAM_PRESETS[quality].maxWidth);
  const sourceSize = source?.key === sourceKey ? source.size : undefined;
  const latestSourceKey = useRef(sourceKey);
  latestSourceKey.current = sourceKey;
  useEffect(
    () => () => {
      ++refreshGeneration.current;
    },
    [ros, sourceKey]
  );

  const refreshCamera = async () => {
    const generation = ++refreshGeneration.current;
    const refreshed = imageSource === 'webrtc' ? true : onRefreshTopics ? await onRefreshTopics() : true;
    if (refreshed && generation === refreshGeneration.current) setStreamRevision(createUuid());
  };

  useEffect(() => {
    if (!isTopicLive || !needsSourceSize || sourceSize !== undefined) return;
    const key = sourceKey;
    void probeCameraSourceSize(videoStreamBaseUrl, cameraTopic).then(size => {
      if (latestSourceKey.current === key) setSource({ key, size });
    });
  }, [isTopicLive, needsSourceSize, sourceSize, sourceKey, videoStreamBaseUrl, cameraTopic]);

  const setQuality = (next: CameraStreamQuality) => {
    if (onStreamQualityChange) onStreamQualityChange(next);
    else setLocalQuality(next);
  };

  useEffect(() => {
    // Pointing an <img> at a topic web_video_server is not publishing returns an empty
    // multipart response, which WebKitGTK 2.52.6 dereferences null on: it takes the whole
    // renderer down, so the window freezes on its last frame. A saved layout outlives the
    // topics it was built against, so availability is checked rather than assumed.
    setNotice(null);
    if (imageSource !== 'stream') {
      setStreamUrl(null);
      setError(null);
      return;
    }
    if (isTopicLive) {
      const awaitingPanelSize =
        !explicitSize && CAMERA_STREAM_PRESETS[quality].fitPanel && typeof ResizeObserver !== 'undefined' && !panelSize;
      if ((needsSourceSize && sourceSize === undefined) || awaitingPanelSize) {
        // Without the camera's aspect ratio a scaled stream would come out stretched.
        setStreamUrl(null);
        setError(null);
        return;
      }
      try {
        const params = explicitSize
          ? { width: streamWidth, height: streamHeight, quality: CAMERA_STREAM_PRESETS[quality].jpegQuality }
          : resolveCameraStreamParams({
              quality,
              source: sourceSize ?? null,
              panel: panelSize,
              devicePixelRatio: typeof window === 'undefined' ? 1 : window.devicePixelRatio,
            });
        const url = buildCameraStreamUrl({
          topic: cameraTopic,
          streamType,
          ...params,
          baseUrl: videoStreamBaseUrl,
          refresh: streamRevision,
        });
        setStreamUrl(url);
        setError(null);
      } catch (e) {
        console.error('[CameraView] Error constructing stream URL:', e);
        setError('Failed to construct stream URL.');
        setStreamUrl(null);
      }
    } else {
      setStreamUrl(null);
      setError(null);
      if (!cameraTopic)
        setNotice(
          availableTopics.length
            ? 'Pick a camera topic to see its stream'
            : 'No camera topics yet. Start a camera publisher, then refresh.'
        );
      else if (!ros?.isConnected) setNotice('Connecting…');
      else setError('Camera topic is not being published.');
      return;
    }
  }, [
    ros,
    ros?.isConnected,
    cameraTopic,
    availableTopics.length,
    isTopicLive,
    imageSource,
    streamType,
    streamWidth,
    streamHeight,
    explicitSize,
    needsSourceSize,
    sourceSize,
    panelSize,
    quality,
    videoStreamBaseUrl,
    streamRevision,
  ]);

  return (
    <div className="camera-view">
      <TreePanelMenu
        open={settingsOpen}
        onOpen={() => setSettingsOpen(true)}
        onClose={() => setSettingsOpen(false)}
        buttonLabel="Camera settings"
        buttonTitle="Camera settings"
        panelLabel="Camera settings"
        triggerBarClassName="camera-toolbar"
        triggerContent={<span>Camera</span>}
        triggerAfter={
          <>
            {imageSource !== 'webrtc' && (
              <div className="camera-field camera-topic-field">
                <FiCamera className="camera-topic-icon" aria-hidden="true" />
                <select
                  id={selectId}
                  aria-label="Camera topic"
                  value={cameraTopic}
                  disabled={!availableTopics.length}
                  title={cameraTopic || 'Choose a camera topic'}
                  onChange={event => onTopicChange(event.target.value)}
                >
                  {!availableTopics.includes(cameraTopic) && (
                    <option value={cameraTopic} disabled>
                      {cameraTopic ? `${cameraTopic} (unavailable)` : 'No topic selected'}
                    </option>
                  )}
                  {availableTopics.map(topic => (
                    <option key={topic} value={topic}>
                      {topic}
                    </option>
                  ))}
                </select>
                <FiChevronDown className="camera-select-chevron" aria-hidden="true" />
              </div>
            )}
            <button
              type="button"
              className="camera-refresh"
              aria-label="Refresh camera topics and stream"
              title={refreshingTopics ? 'Refreshing camera topics…' : 'Refresh camera topics and retry the stream'}
              disabled={(imageSource !== 'webrtc' && !ros?.isConnected) || refreshingTopics}
              aria-busy={refreshingTopics}
              onClick={() => void refreshCamera()}
            >
              <FiRefreshCw aria-hidden="true" />
            </button>
          </>
        }
        menuContent={
          <div className="camera-settings panel-settings">
            <header className="camera-settings-header">
              <h3>Camera</h3>
              <button
                type="button"
                className="ui-close camera-settings-close"
                aria-label="Close camera settings"
                onClick={() => setSettingsOpen(false)}
              >
                <FiX aria-hidden="true" />
              </button>
            </header>
            <div className="camera-settings-content">
              <label className="panel-settings-field">
                <span>Image source</span>
                <select
                  aria-label="Camera image source"
                  value={imageSource}
                  onChange={event =>
                    setOptions({
                      imageSource: event.target.value as CameraImageOptions['imageSource'],
                      // A camera opened from a depth layer must still allow a new playback source.
                      ...(settings.renderMode === 'depth' ? { renderMode: undefined } : {}),
                    })
                  }
                >
                  <option value="stream">Camera streamer</option>
                  <option value="ros">ROS messages (color / depth)</option>
                  <option value="webrtc">WebRTC</option>
                </select>
              </label>
              {imageSource === 'stream' && (
                <label className="panel-settings-field">
                  <span>Stream quality</span>
                  <select
                    id={`${selectId}-quality`}
                    aria-label="Stream quality"
                    title="Auto fits this panel. Original uses full-size frames and more bandwidth."
                    value={quality}
                    onChange={event => setQuality(event.target.value as CameraStreamQuality)}
                  >
                    {CAMERA_STREAM_QUALITIES.map(option => (
                      <option key={option} value={option}>
                        {CAMERA_STREAM_PRESETS[option].label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <p className="panel-settings-status">For metric depth, choose ROS messages and a 16UC1, 32FC1 or compressedDepth PNG topic.</p>
              {imageSource === 'webrtc' && <WebRtcSourceSettings value={settings} onChange={setOptions} />}
            </div>
          </div>
        }
      />
      {imageSource !== 'webrtc' && topicsError && (
        <p className="camera-discovery-error" role="alert">
          {topicsError}
        </p>
      )}
      <div className="camera-stream-container" ref={setContainer}>
        {imageSource === 'webrtc' ? (
          <WebRtcCameraVideo key={streamRevision} ros={ros} url={settings.whepUrl} />
        ) : imageSource === 'ros' ? (
          isTopicLive ? (
            <RosCameraImage key={streamRevision} ros={ros} topic={cameraTopic} />
          ) : (
            <div className="placeholder">Waiting for the selected ROS camera topic.</div>
          )
        ) : error ? (
          <div className="error-message">{error}</div>
        ) : notice ? (
          <div className="placeholder">{notice}</div>
        ) : streamUrl && isTopicLive ? (
          streamType === 'mjpeg' ? (
            <SharedCameraImage
              ros={ros}
              src={streamUrl}
              baseUrl={videoStreamBaseUrl}
              alt={`Stream for ${cameraTopic}`}
              onError={() => setError('Could not load this camera stream. Refresh to retry.')}
            />
          ) : (
            <SafeCameraImage
              src={streamUrl}
              allowedStreamBaseUrl={videoStreamBaseUrl}
              alt={`Stream for ${cameraTopic}`}
              onError={() => setError('Could not load this camera stream. Refresh to retry.')}
            />
          )
        ) : (
          <div className="placeholder">
            {needsSourceSize && isTopicLive ? 'Sizing stream…' : 'Waiting for stream URL…'}
          </div>
        )}
      </div>
    </div>
  );
};

export default CameraView;
