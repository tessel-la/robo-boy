import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import CameraView from './CameraView';
import { clearCameraSourceSizes } from '../utils/cameraStreamQuality';

vi.mock('./WebRtcCameraVideo', () => ({
  default: ({ url }: { url: string }) => <div data-testid="native-webrtc">{url}</div>,
}));
vi.mock('./RosCameraImage', () => ({
  default: ({ topic }: { topic: string }) => <div data-testid="ros-image">{topic}</div>,
}));
vi.mock('./WebRtcSourceSettings', () => ({ default: () => <div>WebRTC settings</div> }));
// Mock ROSLIB.Ros
const createMockRos = (isConnected: boolean = true) => ({
  isConnected,
  on: vi.fn(),
  close: vi.fn(),
});

describe('CameraView', () => {
  const defaultProps = {
    ros: createMockRos(true) as any,
    cameraTopic: '/camera/image_raw',
    availableTopics: ['/camera/image_raw', '/camera/depth'],
    onTopicChange: vi.fn(),
    // These cases check the URL web_video_server is given as-is; the presets are covered below.
    streamQuality: 'original' as const,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    clearCameraSourceSizes();
  });

  describe('rendering', () => {
    it('should render the camera view container', () => {
      const { container } = render(<CameraView {...defaultProps} />);

      expect(container.querySelector('.camera-view')).toBeInTheDocument();
    });

    it('should render stream container', () => {
      const { container } = render(<CameraView {...defaultProps} />);

      expect(container.querySelector('.camera-stream-container')).toBeInTheDocument();
    });

    it('should render image element when connected', () => {
      render(<CameraView {...defaultProps} />);

      const img = screen.getByRole('img');
      expect(img).toBeInTheDocument();
    });

    it('should construct correct stream URL', () => {
      render(<CameraView {...defaultProps} />);

      const img = screen.getByRole('img');
      expect(img).toHaveAttribute('src', '/video_stream/stream?topic=/camera/image_raw&type=mjpeg');
    });
  });

  describe('topic selector', () => {
    it('should render topic selector when topics available', () => {
      render(<CameraView {...defaultProps} />);

      expect(screen.getByLabelText('Camera topic')).toBeInTheDocument();
    });

    it('should show all available topics in dropdown', () => {
      render(<CameraView {...defaultProps} />);

      const options = screen.getByLabelText('Camera topic').querySelectorAll('option');
      expect(options).toHaveLength(2);
      expect(options[0]).toHaveValue('/camera/image_raw');
      expect(options[1]).toHaveValue('/camera/depth');
    });

    it('should have current topic selected', () => {
      render(<CameraView {...defaultProps} />);

      const select = screen.getByLabelText('Camera topic');
      expect(select).toHaveValue('/camera/image_raw');
    });

    it('should call onTopicChange when topic selected', () => {
      const mockOnTopicChange = vi.fn();
      render(<CameraView {...defaultProps} onTopicChange={mockOnTopicChange} />);

      const select = screen.getByLabelText('Camera topic');
      fireEvent.change(select, { target: { value: '/camera/depth' } });

      expect(mockOnTopicChange).toHaveBeenCalledWith('/camera/depth');
    });

    it('keeps refresh reachable when no topics are available', () => {
      render(<CameraView {...defaultProps} availableTopics={[]} />);

      expect(screen.getByLabelText('Camera topic')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Refresh camera topics and stream' })).toBeEnabled();
      expect(screen.getByLabelText('Camera topic')).toHaveValue('/camera/image_raw');
    });
  });

  describe('stream URL construction', () => {
    it('should include width when provided', () => {
      render(<CameraView {...defaultProps} streamWidth={640} />);

      const img = screen.getByRole('img');
      expect(img.getAttribute('src')).toContain('width=640');
    });

    it('should include height when provided', () => {
      render(<CameraView {...defaultProps} streamHeight={480} />);

      const img = screen.getByRole('img');
      expect(img.getAttribute('src')).toContain('height=480');
    });

    it('should include custom stream type', () => {
      render(<CameraView {...defaultProps} streamType="ros_compressed" />);

      const img = screen.getByRole('img');
      expect(img.getAttribute('src')).toContain('type=ros_compressed');
    });

    it('should reject invalid topic query delimiters', () => {
      const hostileTopic = '/camera/image_raw&x=<img src=x onerror=alert(1)>';
      // Offered as available, so the URL builder is what has to reject it.
      render(<CameraView {...defaultProps} cameraTopic={hostileTopic} availableTopics={[hostileTopic]} />);

      expect(screen.getByText('Failed to construct stream URL.')).toBeInTheDocument();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
    });

    it('does not stream a topic that is not being published', () => {
      // A saved layout outlives its topics; streaming one anyway crashes the WebKitGTK renderer.
      render(<CameraView {...defaultProps} cameraTopic="/focus_calibration_node/focus_image" />);

      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.getByText('Camera topic is not being published.')).toBeInTheDocument();
    });

    it('streams again once the topic is published', () => {
      const { rerender } = render(<CameraView {...defaultProps} cameraTopic="/camera/late" availableTopics={[]} />);
      expect(screen.queryByRole('img')).not.toBeInTheDocument();

      rerender(<CameraView {...defaultProps} cameraTopic="/camera/late" availableTopics={['/camera/late']} />);

      expect(screen.getByRole('img')).toBeInTheDocument();
    });
  });

  describe('connection states', () => {
    it('should show error when ROS not connected', () => {
      const disconnectedRos = createMockRos(false);
      render(<CameraView {...defaultProps} ros={disconnectedRos as any} />);

      expect(screen.getByText('Connecting…')).toBeInTheDocument();
    });

    it('should show message when no camera topic selected', () => {
      render(<CameraView {...defaultProps} cameraTopic="" />);

      expect(screen.getByText('Pick a camera topic to see its stream')).toBeInTheDocument();
    });
  });

  describe('error handling', () => {
    it('retries a failed stream only after successful topic discovery', async () => {
      let complete: (value: boolean) => void = () => {};
      const onRefreshTopics = vi.fn(
        () =>
          new Promise<boolean>(resolve => {
            complete = resolve;
          })
      );
      render(<CameraView {...defaultProps} onRefreshTopics={onRefreshTopics} />);
      fireEvent.error(screen.getByRole('img'));
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Refresh camera topics and stream' }));
      expect(onRefreshTopics).toHaveBeenCalledOnce();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      complete(false);
      await waitFor(() =>
        expect(screen.getByText('Could not load this camera stream. Refresh to retry.')).toBeInTheDocument()
      );
      fireEvent.click(screen.getByRole('button', { name: 'Refresh camera topics and stream' }));
      complete(true);
      await waitFor(() => expect(screen.getByRole('img')).toBeInTheDocument());
    });

    it('shows discovery failure and disables refresh while discovery is running', () => {
      render(<CameraView {...defaultProps} refreshingTopics topicsError="Could not refresh camera topics." />);
      expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh camera topics.');
      expect(screen.getByRole('button', { name: 'Refresh camera topics and stream' })).toBeDisabled();
    });

    it('shows a missing topic as something to pick, not as an error', () => {
      const { container } = render(<CameraView {...defaultProps} cameraTopic="" />);

      expect(container.querySelector('.error-message')).not.toBeInTheDocument();
      expect(container.querySelector('.placeholder')).toBeInTheDocument();
    });
  });

  describe('alt text', () => {
    it('should have descriptive alt text for image', () => {
      render(<CameraView {...defaultProps} />);

      const img = screen.getByRole('img');
      expect(img).toHaveAttribute('alt', 'Stream for /camera/image_raw');
    });
  });

  describe('stream quality', () => {
    let source: { width: number; height: number } | null;
    let probes: string[];
    let panelSize: { width: number; height: number } | null;

    beforeEach(() => {
      source = { width: 1920, height: 1080 };
      probes = [];
      panelSize = null;
      // The snapshot that reveals the camera's frame size.
      vi.stubGlobal(
        'Image',
        class {
          naturalWidth = 0;
          naturalHeight = 0;
          onload: (() => void) | null = null;
          onerror: (() => void) | null = null;
          removeAttribute() {}
          set src(value: string) {
            probes.push(value);
            setTimeout(() => {
              if (!source) return this.onerror?.();
              this.naturalWidth = source.width;
              this.naturalHeight = source.height;
              this.onload?.();
            });
          }
        }
      );
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(private readonly callback: ResizeObserverCallback) {}
          observe() {
            if (panelSize) this.callback([{ contentRect: panelSize } as ResizeObserverEntry], this as never);
          }
          disconnect() {}
        }
      );
    });

    afterEach(() => vi.unstubAllGlobals());

    const props = { ...defaultProps, streamQuality: undefined };

    it('offers the presets and starts at Auto', () => {
      render(<CameraView {...props} />);

      fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }));
      const select = screen.getByLabelText('Stream quality');
      expect(select).toHaveValue('auto');
      expect([...select.querySelectorAll('option')].map(option => option.value)).toEqual([
        'auto',
        'low',
        'medium',
        'high',
        'original',
      ]);
    });

    it('sizes an Auto stream to the panel, in the camera aspect ratio', async () => {
      panelSize = { width: 600, height: 400 };
      render(<CameraView {...props} />);

      await waitFor(() =>
        expect(screen.getByRole('img')).toHaveAttribute(
          'src',
          '/video_stream/stream?topic=/camera/image_raw&type=mjpeg&width=640&height=360&quality=60'
        )
      );
      expect(probes).toEqual(['/video_stream/snapshot?topic=/camera/image_raw&quality=20']);
    });

    it('waits for the frame size instead of streaming a stretched picture', () => {
      render(<CameraView {...props} streamQuality="low" onStreamQualityChange={vi.fn()} />);

      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.getByText('Sizing stream…')).toBeInTheDocument();
    });

    it('caps a preset at its width and never upscales a smaller camera', async () => {
      const { unmount } = render(<CameraView {...props} streamQuality="low" onStreamQualityChange={vi.fn()} />);
      await waitFor(() =>
        expect(screen.getByRole('img').getAttribute('src')).toMatch(/&width=640&height=360&quality=40$/)
      );
      unmount();

      clearCameraSourceSizes();
      source = { width: 640, height: 480 };
      render(<CameraView {...props} streamQuality="high" onStreamQualityChange={vi.fn()} />);
      await waitFor(() =>
        expect(screen.getByRole('img')).toHaveAttribute(
          'src',
          '/video_stream/stream?topic=/camera/image_raw&type=mjpeg&quality=80'
        )
      );
    });

    it('still lowers the JPEG quality when the frame size cannot be read', async () => {
      source = null;
      render(<CameraView {...props} streamQuality="medium" onStreamQualityChange={vi.fn()} />);

      await waitFor(() =>
        expect(screen.getByRole('img')).toHaveAttribute(
          'src',
          '/video_stream/stream?topic=/camera/image_raw&type=mjpeg&quality=60'
        )
      );
    });

    it('reports a new preset to its owner', () => {
      const onStreamQualityChange = vi.fn();
      render(<CameraView {...props} streamQuality="auto" onStreamQualityChange={onStreamQualityChange} />);

      fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }));
      fireEvent.change(screen.getByLabelText('Stream quality'), { target: { value: 'original' } });

      expect(onStreamQualityChange).toHaveBeenCalledWith('original');
    });
  });
});

it('allows ordinary WebRTC playback with no ROS image topic or metadata', () => {
  render(
    <CameraView
      ros={createMockRos(false) as any}
      cameraTopic=""
      availableTopics={[]}
      onTopicChange={vi.fn()}
      sourceOptions={{ imageSource: 'webrtc', whepUrl: 'https://camera.example/whep' }}
      onSourceOptionsChange={vi.fn()}
    />
  );
  expect(screen.getByTestId('native-webrtc')).toHaveTextContent('https://camera.example/whep');
  expect(screen.queryByLabelText('Camera topic')).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});
it('makes ROS an explicit source choice and reports serializable source settings to the owner', () => {
  const changed = vi.fn();
  const { rerender } = render(
    <CameraView
      ros={createMockRos() as any}
      cameraTopic="/camera/image_raw"
      availableTopics={['/camera/image_raw']}
      onTopicChange={vi.fn()}
      streamQuality="original"
      sourceOptions={{}}
      onSourceOptionsChange={changed}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }));
  fireEvent.change(screen.getByLabelText('Camera image source'), { target: { value: 'ros' } });
  expect(changed).toHaveBeenCalledWith({ imageSource: 'ros' });
  rerender(
    <CameraView
      ros={createMockRos() as any}
      cameraTopic="/camera/image_raw"
      availableTopics={['/camera/image_raw']}
      onTopicChange={vi.fn()}
      sourceOptions={{ imageSource: 'ros' }}
      onSourceOptionsChange={changed}
    />
  );
  expect(screen.getByTestId('ros-image')).toHaveTextContent('/camera/image_raw');
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});

it('uses the shared panel menu and dismisses settings without replacing the image', () => {
  render(
    <CameraView
      ros={createMockRos() as any}
      cameraTopic="/camera/image_raw"
      availableTopics={['/camera/image_raw']}
      onTopicChange={vi.fn()}
      streamQuality="original"
    />
  );
  const image = screen.getByRole('img');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }));
  expect(screen.getByRole('dialog', { name: 'Camera settings' })).toBeInTheDocument();
  expect(screen.getByLabelText('Camera image source')).toHaveValue('stream');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('img')).toBe(image);
});

it('allows a Camera opened from a depth layer to choose a different playback source', () => {
  const changed = vi.fn();
  render(<CameraView ros={createMockRos() as any} cameraTopic="/depth/image" availableTopics={['/depth/image']}
    onTopicChange={vi.fn()} sourceOptions={{ renderMode: 'depth', imageSource: 'ros' }} onSourceOptionsChange={changed} />);
  fireEvent.click(screen.getByRole('button', { name: 'Camera settings' }));
  fireEvent.change(screen.getByLabelText('Camera image source'), { target: { value: 'webrtc' } });
  expect(changed).toHaveBeenCalledWith({ imageSource: 'webrtc', renderMode: undefined });
});
