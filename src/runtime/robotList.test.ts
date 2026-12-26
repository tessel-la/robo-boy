import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchRobotList, MAX_LISTED_ROBOTS, parseRobotList } from './robotList';
import example from '../../config/robot-list.example.json';

describe('robot list', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads names, addresses and optional ports', () => {
    expect(parseRobotList(example)).toEqual([
      { name: 'Assembly robot', host: 'assembly.local' },
      { name: 'Inspection robot', host: '192.168.1.42', rosbridgePort: '19090' },
    ]);
    expect(parseRobotList([{ name: ' Lab ', host: '[fd00::1]' }])).toEqual([{ name: 'Lab', host: 'fd00::1' }]);
    expect(parseRobotList([])).toEqual([]);
  });

  it.each([
    [{}, 'must be an array'],
    [Array(MAX_LISTED_ROBOTS + 1).fill({ name: 'A', host: 'a' }), 'at most 64'],
    [[null], 'Robot 1 in the robot list must be an object'],
    [
      [
        { name: 'A', host: 'a' },
        { name: ' ', host: 'b' },
      ],
      'Robot 2 in the robot list needs a name',
    ],
    [[{ name: 'A' }], 'needs a host name'],
    [[{ name: 'A', host: 'http://a.local' }], 'without a scheme'],
    [[{ name: 'A', host: 'a.local:9090' }], 'without a scheme, port or path'],
    [[{ name: 'A', host: 'a.local/path' }], 'without a scheme'],
    [[{ name: 'A', host: 'a', rosbridgePort: 0 }], 'rosbridgePort to be a number'],
    [[{ name: 'A', host: 'a', rosbridgePort: '9090' }], 'rosbridgePort to be a number'],
    [[{ name: 'A', host: 'a', upstream: 'http://127.0.0.1' }], 'unknown setting "upstream"'],
  ])('refuses an invalid list and says which robot is wrong', (value, message) => {
    expect(() => parseRobotList(value)).toThrow(message);
  });

  it('loads the file served beside the app without a cached copy', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('[{"name":"A","host":"a"}]'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchRobotList()).resolves.toEqual([{ name: 'A', host: 'a' }]);
    expect(String(fetchMock.mock.calls[0][0])).toBe(new URL('/robot-list.json', window.location.href).href);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store' });

    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(fetchRobotList()).resolves.toEqual([]);
    fetchMock.mockResolvedValue(new Response('', { status: 404 }));
    await expect(fetchRobotList()).resolves.toEqual([]);
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(fetchRobotList()).rejects.toThrow('500');
  });
});
