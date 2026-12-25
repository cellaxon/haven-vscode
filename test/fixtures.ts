// wslc 3.0.5 실제 출력에서 가져와 이름·경로·ID를 꾸민 값으로 바꾼 표본.
export const LIST_OUTPUT = [
  JSON.stringify({
    Command: '"docker-entrypoint.sh postgres"',
    CreatedAt: '2026-11-26 12:02:23 +0900 GMT+9',
    HealthStatus: 'healthy',
    ID: '1111111111111111111111111111111111111111111111111111111111111111',
    Image: 'postgres:16-alpine',
    Labels:
      'com.docker.compose.project=shop,com.docker.compose.service=db,com.microsoft.wsl.container.metadata={"V1":{"Flags":32,"Ports":[{"BindingAddress":"127.0.0.1","ContainerPort":5432}],"Volumes":[{"HostPath":"C:\\\\site"}]}}',
    LocalVolumes: '1',
    Mounts: '/mnt/{00000000-0000-4000-8000-000000000001},shop-db-data',
    Names: 'shop-db-1',
    Networks: 'shop-net',
    Ports: '127.0.0.1:5432->5432/tcp',
    RunningFor: '13 hours ago',
    State: 'running',
    Status: 'Up 13 hours (healthy)',
  }),
  JSON.stringify({
    Command: '"java -jar /app/app.jar"',
    CreatedAt: '2026-10-30 02:15:05 +0900 GMT+9',
    HealthStatus: 'unhealthy',
    ID: '2222222222222222222222222222222222222222222222222222222222222222',
    Image: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    Labels: 'org.opencontainers.image.version=22.04',
    Mounts: '',
    Names: 'example-job',
    Networks: 'bridge',
    Ports: '',
    RunningFor: '3 weeks ago',
    State: 'exited',
    Status: 'Exited (255) 10 days ago',
  }),
].join('\n')

export const IMAGES_OUTPUT = [
  '{"Containers":"1","CreatedAt":"2026-10-22 07:57:10 +0900 GMT+9","CreatedSince":"5 weeks ago","Digest":"<none>","ID":"aaaaaaaaaaaa","Repository":"postgres","SharedSize":"N/A","Size":"294MB","Tag":"16-alpine","UniqueSize":"N/A"}',
  '{"Containers":"0","CreatedAt":"2026-10-30 02:15:02 +0900 GMT+9","CreatedSince":"3 weeks ago","Digest":"<none>","ID":"bbbbbbbbbbbb","Repository":"<none>","SharedSize":"N/A","Size":"375MB","Tag":"<none>","UniqueSize":"N/A"}',
].join('\n')

export const VOLUMES_OUTPUT =
  '{"Availability":"N/A","Driver":"guest","Group":"N/A","Labels":"com.docker.compose.project=shop","Links":"N/A","Mountpoint":"/var/lib/docker/volumes/shop-db-data/_data","Name":"shop-db-data","Scope":"local","Size":"N/A","Status":"N/A"}'

export const NETWORKS_OUTPUT = [
  '{"CreatedAt":"2026-11-26 03:02:22.198418 +0000 UTC","Driver":"bridge","ID":"cccccccccccc","IPv4":"true","IPv6":"false","Internal":"false","Labels":"","Name":"bridge","Scope":"local"}',
  '{"CreatedAt":"2026-11-26 03:02:22.9416412 +0000 UTC","Driver":"bridge","ID":"dddddddddddd","IPv4":"true","IPv6":"false","Internal":"true","Labels":"com.docker.compose.project=shop","Name":"shop-net","Scope":"local"}',
].join('\n')

export const STATS_OUTPUT =
  '{"BlockIO":"90.7MB / 1.44GB","CPUPerc":"2.43%","ID":"1111111111111111111111111111111111111111111111111111111111111111","MemPerc":"2.58%","MemUsage":"204.9MiB / 7.756GiB","Name":"shop-db-1","NetIO":"54.4MB / 53.8MB","PIDs":16}'

export const INSPECT_OUTPUT = JSON.stringify([
  {
    Config: {
      Cmd: ['postgres'],
      Entrypoint: ['docker-entrypoint.sh'],
      Env: ['POSTGRES_PASSWORD=secret', 'PATH=/usr/bin'],
      Healthcheck: { Interval: 10000000000, Retries: 10, Test: ['CMD-SHELL', 'pg_isready -U "$POSTGRES_USER"'], Timeout: 5000000000 },
      Image: 'postgres:16-alpine',
      Labels: { 'com.docker.compose.project': 'shop' },
      User: '',
      WorkingDir: '/',
    },
    Created: '2026-11-26T03:02:23.2542907Z',
    HostConfig: { Memory: 0, NanoCpus: 1500000000, NetworkMode: 'shop-net', RestartPolicy: { MaximumRetryCount: 0, Name: 'no' } },
    Id: '1111111111111111111111111111111111111111111111111111111111111111',
    Image: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    Mounts: [
      { Destination: '/docker-entrypoint-initdb.d', Name: '', ReadWrite: false, Source: 'C:\\site\\db', Type: 'bind' },
      { Destination: '/var/lib/postgresql/data', Name: 'shop-db-data', ReadWrite: true, Source: 'shop-db-data', Type: 'volume' },
    ],
    Name: '/shop-db-1',
    NetworkSettings: {
      Networks: { 'shop-net': { Aliases: ['db'], Gateway: '172.19.0.1', IPAddress: '172.19.0.2', MacAddress: '02:42:ac:13:00:02' } },
    },
    Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '5432' }] },
    State: {
      ExitCode: 0,
      FinishedAt: '0001-01-01T00:00:00Z',
      Health: {
        FailingStreak: 0,
        Log: [{ End: '2026-11-26T15:46:49.629409Z', ExitCode: 0, Output: 'accepting connections\n', Start: '2026-11-26T15:46:49.5799659Z' }],
        Status: 'healthy',
      },
      Running: true,
      StartedAt: '2026-11-26T03:02:24Z',
      Status: 'running',
    },
  },
])
