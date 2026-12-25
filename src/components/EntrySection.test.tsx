import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EntrySection from './EntrySection';
import { setEnterpriseSession } from '../features/enterprise/session';
import { RECENT_CONNECTIONS_STORAGE_KEY } from '../runtime/recentConnections';

vi.mock('animejs', () => ({
  default: Object.assign(
    vi.fn(() => ({ pause: vi.fn(), add: vi.fn() })),
    {
      timeline: vi.fn((options: { complete?: () => void }) => {
        options.complete?.();
        return { add: vi.fn().mockReturnThis(), pause: vi.fn() };
      }),
    }
  ),
}));

vi.mock('../utils/animations', () => ({
  animateAdvancedForm: vi.fn(),
  animateButtonPress: vi.fn(),
  prefersReducedMotion: vi.fn(() => false),
  animateLandingPage: vi.fn(),
}));

const packagedApp = window as typeof window & { __TAURI_INTERNALS__?: unknown };

/** The packaged shell, which unlike a browser was not served from any host. */
const runPackaged = () => {
  packagedApp.__TAURI_INTERNALS__ = {};
};

const serveRobotList = (list: unknown, status = 200) => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(list), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('EntrySection connection target', () => {
  beforeEach(() => {
    localStorage.clear();
    serveRobotList([]);
  });

  afterEach(() => {
    delete packagedApp.__TAURI_INTERNALS__;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    setEnterpriseSession(null);
  });

  it('explains multiple workspaces and labels the host form disclosure', () => {
    render(<EntrySection onConnect={vi.fn()} />);
    expect(screen.getByText('Each connection has its own workspace. Add more as you go.')).toBeVisible();
    expect(screen.queryByText(/Powered by/)).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: /Choose another robot/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const form = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(form).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(form).toHaveAttribute('aria-hidden', 'false');
    expect(screen.getByRole('textbox', { name: 'Host or IP' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Hide connection details/ }));
    expect(form).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps all configured robots selectable after one company sign-in', () => {
    vi.stubEnv('VITE_ENTERPRISE_LOGIN', 'true');
    vi.stubEnv('VITE_ENTERPRISE_SERVER_URL', 'https://fleet.example');
    setEnterpriseSession({
      user: { id: 'alice', name: 'Alice' },
      expires: Date.now() + 60000,
      robots: [
        { id: 'assembly', name: 'Assembly robot' },
        { id: 'inspection', name: 'Inspection robot' },
      ],
    });
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);
    expect(screen.getByRole('option', { name: 'Assembly robot' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Robot' }), { target: { value: 'inspection' } });
    fireEvent.click(screen.getByRole('button', { name: /Quick Connect/ }));
    expect(onConnect).toHaveBeenCalledWith(
      expect.objectContaining({ enterpriseRobotId: 'inspection', ros2Value: 'fleet.example' })
    );
  });

  it('keeps manual host/IP configuration after company login without a robot list', () => {
    runPackaged();
    vi.stubEnv('VITE_ENTERPRISE_LOGIN', 'true');
    vi.stubEnv('VITE_ENTERPRISE_SERVER_URL', 'https://fleet.example');
    setEnterpriseSession({ user: { id: 'alice', name: 'Alice' }, expires: Date.now() + 60000, robots: [] });
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);
    expect(screen.queryByRole('combobox', { name: 'Robot' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Host or IP'), { target: { value: '192.168.1.42' } });
    fireEvent.click(screen.getByText('Connection ports'));
    fireEvent.change(screen.getByLabelText('ROS'), { target: { value: '19090' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(onConnect).toHaveBeenCalledWith(
      expect.objectContaining({ ros2Value: '192.168.1.42', rosbridgePort: '19090' })
    );
  });

  it('offers the deployment robots next to the address field', async () => {
    serveRobotList([
      { name: 'Assembly robot', host: 'assembly.local' },
      { name: 'Inspection robot', host: '192.168.1.42', rosbridgePort: 19090 },
    ]);
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([
        { host: 'assembly.local', lastConnectedAt: 3 },
        { host: '192.168.1.42', lastConnectedAt: 2 },
        { host: 'other.local', lastConnectedAt: 1 },
      ])
    );
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);

    fireEvent.click(await screen.findByRole('button', { name: /Inspection robot/ }));
    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: '192.168.1.42',
      rosbridgePort: '19090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
      robotName: 'Inspection robot',
    });
    expect(screen.getByRole('region', { name: 'Robots' })).toHaveTextContent('2 available');
    expect(screen.getByRole('button', { name: /Quick Connect/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Choose another robot/ })).toBeInTheDocument();
    // The listed target is not repeated; the same host on other ports and other hosts stay.
    expect(screen.getByText('2 saved')).toBeInTheDocument();
    expect(screen.queryByTitle('Connect to assembly.local')).not.toBeInTheDocument();
    expect(screen.getByTitle('Connect to 192.168.1.42')).toBeInTheDocument();
  });

  it('shows nothing extra without a list, and says when a list cannot be loaded', async () => {
    const { unmount } = render(<EntrySection onConnect={vi.fn()} />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Robots' })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmount();

    vi.spyOn(console, 'warn').mockImplementation(() => {});
    serveRobotList({}, 500);
    render(<EntrySection onConnect={vi.fn()} />);
    expect(await screen.findByRole('status')).toHaveTextContent('You can still enter an address');
    expect(screen.getByRole('button', { name: /Choose another robot/ })).toBeInTheDocument();
  });

  it('offers listed robots on the first launch of the packaged app', async () => {
    runPackaged();
    serveRobotList([{ name: 'Assembly robot', host: 'assembly.local' }]);
    render(<EntrySection onConnect={vi.fn()} />);
    expect(await screen.findByRole('button', { name: /Assembly robot/ })).toBeInTheDocument();
    expect(screen.getByText(/Choose a robot, or enter the address/)).toBeInTheDocument();
    expect(screen.getByLabelText('Host or IP')).toBeVisible();
  });

  it('keeps a company registry exclusive unless the deployment also allows typed addresses', async () => {
    vi.stubEnv('VITE_ENTERPRISE_LOGIN', 'true');
    vi.stubEnv('VITE_ENTERPRISE_SERVER_URL', 'https://fleet.example');
    const fetchMock = serveRobotList([{ name: 'Lab robot', host: 'lab.local' }]);
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([
        { host: 'fleet.example', lastConnectedAt: 2 },
        { host: 'other.local', lastConnectedAt: 1 },
      ])
    );
    const session = {
      user: { id: 'alice', name: 'Alice' },
      expires: Date.now() + 60000,
      robots: [{ id: 'assembly', name: 'Assembly robot' }],
    };
    setEnterpriseSession(session);
    const { unmount } = render(<EntrySection onConnect={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Choose another robot/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Recent')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    unmount();

    setEnterpriseSession({ ...session, manualConnections: true });
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);
    expect(screen.getByRole('combobox', { name: 'Robot' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Lab robot/ })).toBeInTheDocument();
    expect(screen.getByText('1 saved')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Host or IP'), { target: { value: '192.168.1.42' } });
    fireEvent.submit(screen.getByLabelText('Host or IP').closest('form')!);
    expect(onConnect).toHaveBeenLastCalledWith({
      ros2Option: 'ip',
      ros2Value: '192.168.1.42',
      rosbridgePort: '9090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
    });
  });

  it('asks the packaged app for a host rather than offering localhost', () => {
    runPackaged();

    render(<EntrySection onConnect={vi.fn()} />);

    expect(screen.queryByText('Quick Connect')).not.toBeInTheDocument();
    expect(screen.getByText(/Enter the address of the computer running the ROS stack/)).toBeInTheDocument();
    // The form that asks for one is the screen, so there is no advanced pane to open first.
    expect(screen.getByLabelText('Host or IP')).toBeVisible();
    expect(screen.queryByTitle('Advanced options')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByText(/Domain ID/)).not.toBeInTheDocument();
    expect(screen.getByText('Connection ports').closest('details')).not.toHaveAttribute('open');
  });

  it('connects the packaged app to the host it asked for', () => {
    runPackaged();
    const onConnect = vi.fn();

    render(<EntrySection onConnect={onConnect} />);
    fireEvent.change(screen.getByLabelText('Host or IP'), { target: { value: '192.168.1.42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: '192.168.1.42',
      rosbridgePort: '9090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
    });
  });

  it('offers the last host that worked once the packaged app has one', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([{ host: 'robot.local', lastConnectedAt: 10 }])
    );
    runPackaged();
    const onConnect = vi.fn();

    render(<EntrySection onConnect={onConnect} />);

    // The host also appears in the Recent list, so name the button rather than the text.
    expect(screen.getByRole('button', { name: /Quick Connect/ })).toHaveTextContent('robot.local');
    expect(screen.queryByText(/Enter the address of the computer/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Quick Connect/ }));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: 'robot.local',
      rosbridgePort: '9090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
    });
  });

  it.each(['roboBoyDesktop', '__TAURI_INTERNALS__'])(
    'quick connects with the latest saved host and ports in %s',
    marker => {
      vi.stubGlobal(marker, {});
      localStorage.setItem(
        RECENT_CONNECTIONS_STORAGE_KEY,
        JSON.stringify([
          { host: 'older.local', rosbridgePort: '29090', lastConnectedAt: 10 },
          {
            host: '192.168.1.42',
            rosbridgePort: '19090',
            videoStreamPort: '18080',
            meshResourcesPort: '18000',
            lastConnectedAt: 20,
          },
        ])
      );
      const onConnect = vi.fn();

      render(<EntrySection onConnect={onConnect} />);
      fireEvent.click(screen.getByRole('button', { name: /Quick Connect/ }));

      expect(onConnect).toHaveBeenCalledExactlyOnceWith({
        ros2Option: 'ip',
        ros2Value: '192.168.1.42',
        rosbridgePort: '19090',
        videoStreamPort: '18080',
        meshResourcesPort: '18000',
      });
    }
  );

  it('still offers the page it was served from in a browser', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([{ host: 'robot.local', rosbridgePort: '19090', lastConnectedAt: 10 }])
    );
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);

    expect(screen.getByText('Quick Connect')).toBeInTheDocument();
    expect(screen.getByTitle(`Connect to ${window.location.hostname}`)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Quick Connect/ }));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: window.location.hostname,
      rosbridgePort: '9090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
    });
  });
});

describe('EntrySection recent connections', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps an older connection beyond the first five available with its saved ports', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify(
        Array.from({ length: 20 }, (_, index) => ({
          host: `robot-${index}.local`,
          rosbridgePort: '19090',
          lastConnectedAt: index,
        }))
      )
    );
    const onConnect = vi.fn();
    render(<EntrySection onConnect={onConnect} />);
    expect(screen.getAllByRole('button', { name: /^Remove robot-/ })).toHaveLength(20);
    expect(screen.getByText('20 saved')).toBeVisible();
    fireEvent.click(screen.getByTitle('Connect to robot-0.local'));
    expect(onConnect).toHaveBeenCalledWith(
      expect.objectContaining({ ros2Value: 'robot-0.local', rosbridgePort: '19090' })
    );
  });

  it('connects to a recent host', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([{ host: 'robot.tailnet.ts.net', lastConnectedAt: 10 }])
    );
    const onConnect = vi.fn();

    render(<EntrySection onConnect={onConnect} />);
    fireEvent.click(screen.getByTitle('Connect to robot.tailnet.ts.net'));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: 'robot.tailnet.ts.net',
      rosbridgePort: '9090',
      videoStreamPort: '8080',
      meshResourcesPort: '8000',
    });
  });

  it('connects to a recent host with its saved service ports', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([
        {
          host: 'robot.tailnet.ts.net',
          rosbridgePort: '19090',
          videoStreamPort: '18080',
          meshResourcesPort: '18000',
          lastConnectedAt: 10,
        },
      ])
    );
    const onConnect = vi.fn();

    render(<EntrySection onConnect={onConnect} />);
    fireEvent.click(screen.getByTitle('Connect to robot.tailnet.ts.net'));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: 'robot.tailnet.ts.net',
      rosbridgePort: '19090',
      videoStreamPort: '18080',
      meshResourcesPort: '18000',
    });
  });

  it('submits the selected service ports from the advanced form', () => {
    const onConnect = vi.fn();

    render(<EntrySection onConnect={onConnect} />);
    fireEvent.click(screen.getByRole('button', { name: /Choose another robot/ }));
    fireEvent.change(screen.getByLabelText('Host or IP'), { target: { value: 'robot.tailnet.ts.net' } });
    fireEvent.click(screen.getByText('Connection ports'));
    expect(screen.getByText('Connection ports').closest('details')).toHaveAttribute('open');
    fireEvent.change(screen.getByLabelText('ROS'), { target: { value: '19,090' } });
    fireEvent.change(screen.getByLabelText('Video'), { target: { value: '18,080' } });
    fireEvent.change(screen.getByLabelText('Mesh'), { target: { value: '18,000' } });
    // Collapsing the secondary settings preserves the selected ports on submit.
    fireEvent.click(screen.getByText('Connection ports'));
    expect(screen.getByText('Connection ports').closest('details')).not.toHaveAttribute('open');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(onConnect).toHaveBeenCalledWith({
      ros2Option: 'ip',
      ros2Value: 'robot.tailnet.ts.net',
      rosbridgePort: '19090',
      videoStreamPort: '18080',
      meshResourcesPort: '18000',
    });
  });

  it('removes a recent host from the landing screen', () => {
    localStorage.setItem(
      RECENT_CONNECTIONS_STORAGE_KEY,
      JSON.stringify([{ host: 'robot.tailnet.ts.net', lastConnectedAt: 10 }])
    );

    render(<EntrySection onConnect={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove robot.tailnet.ts.net' }));

    expect(screen.queryByTitle('Connect to robot.tailnet.ts.net')).not.toBeInTheDocument();
  });
});
