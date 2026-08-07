import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useStore, postMessage } from '../store';
import { Route, Plus, Trash2, Code, Settings2, Filter, Clock, Waves, ArrowUp, ArrowDown } from 'lucide-react';
import type {
  RouteConfig,
  HttpMethod,
  ResponseConfig,
  ChaosConfig,
  GraphQlRoute,
  StreamConfig,
  StreamChunk,
  LlmGeneratorConfig,
} from '../types';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Button,
  Input,
  Textarea,
  FormGroup,
  Label,
  FormHint,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Badge,
  getMethodVariant,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from './ui';

const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];
const STATUS_CODES = [
  { code: 200, text: 'OK' },
  { code: 201, text: 'Created' },
  { code: 204, text: 'No Content' },
  { code: 400, text: 'Bad Request' },
  { code: 401, text: 'Unauthorized' },
  { code: 403, text: 'Forbidden' },
  { code: 404, text: 'Not Found' },
  { code: 500, text: 'Internal Server Error' },
];

const tabs = [
  { id: 'basic', label: 'Basic', icon: Route },
  { id: 'response', label: 'Response', icon: Code },
  { id: 'matching', label: 'Matching', icon: Filter },
  { id: 'advanced', label: 'Advanced', icon: Settings2 },
];

export function RouteModal() {
  const { editingRoute, selectedServerId, showRouteModal, setShowRouteModal, setEditingRoute } = useStore();

  const [activeTab, setActiveTab] = useState('basic');

  // Basic
  const [name, setName] = useState('');
  const [method, setMethod] = useState<HttpMethod>('GET');
  const [path, setPath] = useState('');

  // Response
  const [responseType, setResponseType] = useState<'static' | 'dynamic' | 'proxy' | 'stream'>('static');
  const [statusCode, setStatusCode] = useState(200);
  const [contentType, setContentType] = useState('application/json');
  const [responseBody, setResponseBody] = useState('{\n  \n}');
  const [responseHeaders, setResponseHeaders] = useState<{ key: string; value: string }[]>([]);

  // Stream (response type 'stream')
  const [streamMode, setStreamMode] = useState<StreamConfig['mode']>('sse');
  const [streamIntervalMs, setStreamIntervalMs] = useState<number | ''>('');
  const [streamEndWithDone, setStreamEndWithDone] = useState(false);
  // Generator and Chunks are mutually exclusive — this toggle decides which one is sent.
  const [streamSource, setStreamSource] = useState<'generator' | 'chunks'>('generator');
  const [generatorProtocol, setGeneratorProtocol] =
    useState<LlmGeneratorConfig['protocol']>('openai-chat');
  const [generatorReply, setGeneratorReply] = useState('');
  const [generatorModel, setGeneratorModel] = useState('');
  const [generatorTokensPerSecond, setGeneratorTokensPerSecond] = useState<number | ''>('');
  const [streamChunks, setStreamChunks] = useState<
    { event: string; id: string; data: string; delayMs: string }[]
  >([]);

  // Matching
  const [matchHeaders, setMatchHeaders] = useState<{ key: string; value: string }[]>([]);
  const [matchQuery, setMatchQuery] = useState<{ key: string; value: string }[]>([]);

  // Advanced
  const [delayType, setDelayType] = useState<'none' | 'fixed' | 'random'>('none');
  const [delayValue, setDelayValue] = useState(0);
  const [delayMin, setDelayMin] = useState(0);
  const [delayMax, setDelayMax] = useState(1000);
  const [priority, setPriority] = useState(0);

  // Chaos override: 'inherit' (undefined), 'override' (enabled:true + fields),
  // 'exempt' (enabled:false — opts the route out of server chaos entirely).
  const [chaosMode, setChaosMode] = useState<'inherit' | 'override' | 'exempt'>('inherit');
  const [chaosFailureRate, setChaosFailureRate] = useState(0.2);
  const [chaosFailureStatus, setChaosFailureStatus] = useState(503);
  const [chaosMinDelay, setChaosMinDelay] = useState(0);
  const [chaosMaxDelay, setChaosMaxDelay] = useState(0);

  // GraphQL-native matching (shown when path/method suggest GraphQL).
  const [gqlEnabled, setGqlEnabled] = useState(false);
  const [gqlOperationName, setGqlOperationName] = useState('');
  const [gqlOperationType, setGqlOperationType] =
    useState<GraphQlRoute['operationType']>('query');

  const isEditing = !!editingRoute;
  const looksGraphql =
    method === 'POST' && /graphql/i.test(path);

  useEffect(() => {
    if (editingRoute) {
      setName(editingRoute.name);
      setMethod(Array.isArray(editingRoute.method) ? editingRoute.method[0] : editingRoute.method);
      setPath(editingRoute.path);
      setResponseType(editingRoute.response.type as any);
      setStatusCode(editingRoute.response.statusCode);
      setContentType(editingRoute.response.body?.contentType || 'application/json');
      setResponseBody(
        typeof editingRoute.response.body?.content === 'string'
          ? editingRoute.response.body.content
          : JSON.stringify(editingRoute.response.body?.content, null, 2) || '{\n  \n}'
      );

      const headers = Object.entries(editingRoute.response.headers || {}).map(([key, value]) => ({
        key,
        value,
      }));
      setResponseHeaders(headers);

      const stream = editingRoute.response.stream;
      if (editingRoute.response.type === 'stream' && stream) {
        setStreamMode(stream.mode);
        setStreamIntervalMs(stream.intervalMs ?? '');
        setStreamEndWithDone(!!stream.endWithDone);
        if (stream.generator) {
          setStreamSource('generator');
          setGeneratorProtocol(stream.generator.protocol);
          setGeneratorReply(stream.generator.reply);
          setGeneratorModel(stream.generator.model || '');
          setGeneratorTokensPerSecond(stream.generator.tokensPerSecond ?? '');
        } else {
          setStreamSource('chunks');
          setGeneratorProtocol('openai-chat');
          setGeneratorReply('');
          setGeneratorModel('');
          setGeneratorTokensPerSecond('');
        }
        setStreamChunks(
          (stream.chunks || []).map((c) => ({
            event: c.event || '',
            id: c.id || '',
            data: c.data,
            delayMs: c.delayMs !== undefined ? String(c.delayMs) : '',
          }))
        );
      } else {
        setStreamMode('sse');
        setStreamIntervalMs('');
        setStreamEndWithDone(false);
        setStreamSource('generator');
        setGeneratorProtocol('openai-chat');
        setGeneratorReply('');
        setGeneratorModel('');
        setGeneratorTokensPerSecond('');
        setStreamChunks([]);
      }

      if (editingRoute.matcher?.headers) {
        setMatchHeaders(
          Object.entries(editingRoute.matcher.headers).map(([key, value]) => ({ key, value }))
        );
      }
      if (editingRoute.matcher?.queryParams) {
        setMatchQuery(
          Object.entries(editingRoute.matcher.queryParams).map(([key, value]) => ({ key, value }))
        );
      }

      if (editingRoute.delay) {
        setDelayType(editingRoute.delay.type);
        if (editingRoute.delay.type === 'fixed') {
          setDelayValue(editingRoute.delay.value || 0);
        } else {
          setDelayMin(editingRoute.delay.min || 0);
          setDelayMax(editingRoute.delay.max || 1000);
        }
      }

      setPriority(editingRoute.priority || 0);

      const chaos = editingRoute.chaos;
      if (!chaos) {
        setChaosMode('inherit');
      } else if (chaos.enabled) {
        setChaosMode('override');
        setChaosFailureRate(chaos.failureRate ?? 0.2);
        setChaosFailureStatus(chaos.failureStatus ?? 503);
        setChaosMinDelay(chaos.minDelayMs ?? 0);
        setChaosMaxDelay(chaos.maxDelayMs ?? 0);
      } else {
        setChaosMode('exempt');
      }

      if (editingRoute.graphql) {
        setGqlEnabled(true);
        setGqlOperationName(editingRoute.graphql.operationName);
        setGqlOperationType(editingRoute.graphql.operationType);
      } else {
        setGqlEnabled(false);
        setGqlOperationName('');
        setGqlOperationType('query');
      }
    } else {
      setName('');
      setMethod('GET');
      setPath('/');
      setResponseType('static');
      setStatusCode(200);
      setContentType('application/json');
      setResponseBody('{\n  \n}');
      setResponseHeaders([]);
      setStreamMode('sse');
      setStreamIntervalMs('');
      setStreamEndWithDone(false);
      setStreamSource('generator');
      setGeneratorProtocol('openai-chat');
      setGeneratorReply('');
      setGeneratorModel('');
      setGeneratorTokensPerSecond('');
      setStreamChunks([]);
      setMatchHeaders([]);
      setMatchQuery([]);
      setDelayType('none');
      setDelayValue(0);
      setDelayMin(0);
      setDelayMax(1000);
      setPriority(0);
      setChaosMode('inherit');
      setChaosFailureRate(0.2);
      setChaosFailureStatus(503);
      setChaosMinDelay(0);
      setChaosMaxDelay(0);
      setGqlEnabled(false);
      setGqlOperationName('');
      setGqlOperationType('query');
      setActiveTab('basic');
    }
  }, [editingRoute]);

  const handleClose = () => {
    setShowRouteModal(false);
    setEditingRoute(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedServerId) {
      alert('No server selected');
      return;
    }

    if (!path.startsWith('/')) {
      alert('Path must start with /');
      return;
    }

    // Stream config is built up-front so validation errors can bail before any
    // postMessage is sent — mirrors the StreamConfigSchema refinement server-side
    // (chunks non-empty OR a generator, exactly one of the two).
    let streamConfig: StreamConfig | undefined;
    if (responseType === 'stream') {
      if (streamSource === 'generator') {
        const reply = generatorReply.trim();
        if (!reply) {
          alert('Generator reply is required (or switch Content Source to Chunks).');
          setActiveTab('response');
          return;
        }
        const generator: LlmGeneratorConfig = { protocol: generatorProtocol, reply };
        if (generatorModel.trim()) generator.model = generatorModel.trim();
        if (generatorTokensPerSecond !== '') generator.tokensPerSecond = Number(generatorTokensPerSecond);
        streamConfig = { mode: streamMode, generator };
      } else {
        const chunks: StreamChunk[] = streamChunks
          .filter((c) => c.data.trim().length > 0)
          .map((c) => {
            const chunk: StreamChunk = { data: c.data };
            if (c.event.trim()) chunk.event = c.event.trim();
            if (c.id.trim()) chunk.id = c.id.trim();
            if (c.delayMs.trim() !== '' && !Number.isNaN(Number(c.delayMs))) {
              chunk.delayMs = Number(c.delayMs);
            }
            return chunk;
          });
        if (chunks.length === 0) {
          alert('Add at least one chunk with data (or switch Content Source to Generator).');
          setActiveTab('response');
          return;
        }
        streamConfig = { mode: streamMode, chunks };
      }
      if (streamIntervalMs !== '') streamConfig.intervalMs = Number(streamIntervalMs);
      if (streamMode === 'sse' && streamEndWithDone) streamConfig.endWithDone = true;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(responseBody);
    } catch {
      parsedBody = responseBody;
    }

    // Stream responses don't use the static body/content-type fields — the
    // StreamEngine sets its own Content-Type per mode and merges route headers
    // UNDER it, so forcing a default here would silently break the stream.
    const headersObj: Record<string, string> = {};
    if (responseType !== 'stream') {
      headersObj['Content-Type'] = contentType;
    }
    responseHeaders.forEach((h) => {
      if (h.key) headersObj[h.key] = h.value;
    });

    const matcher: RouteConfig['matcher'] = {};
    if (matchHeaders.length > 0) {
      matcher.headers = {};
      matchHeaders.forEach((h) => {
        if (h.key) matcher.headers![h.key] = h.value;
      });
    }
    if (matchQuery.length > 0) {
      matcher.queryParams = {};
      matchQuery.forEach((q) => {
        if (q.key) matcher.queryParams![q.key] = q.value;
      });
    }

    const response: ResponseConfig = {
      type: responseType,
      statusCode,
      headers: headersObj,
      // Static body only applies to non-stream types; stream content comes from
      // response.stream (generator or chunks) instead.
      ...(responseType === 'stream'
        ? { stream: streamConfig }
        : { body: { contentType, content: parsedBody } }),
    };

    let chaos: ChaosConfig | undefined;
    if (chaosMode === 'override') {
      chaos = {
        enabled: true,
        failureRate: chaosFailureRate,
        failureStatus: chaosFailureStatus,
        minDelayMs: chaosMinDelay || undefined,
        maxDelayMs: chaosMaxDelay || undefined,
      };
    } else if (chaosMode === 'exempt') {
      chaos = { enabled: false };
    }

    const graphql: GraphQlRoute | undefined =
      gqlEnabled && gqlOperationName.trim()
        ? { operationName: gqlOperationName.trim(), operationType: gqlOperationType }
        : undefined;

    // chaos/graphql are always sent (possibly undefined) so clearing them in the
    // modal round-trips through the merge in MockServerManager.updateRoute.
    const routeData: Partial<RouteConfig> = {
      name: name || path,
      enabled: true,
      method,
      path,
      response,
      matcher: Object.keys(matcher).length > 0 ? matcher : undefined,
      delay:
        delayType === 'none'
          ? undefined
          : delayType === 'fixed'
          ? { type: 'fixed', value: delayValue }
          : { type: 'random', min: delayMin, max: delayMax },
      priority: priority || undefined,
      chaos,
      graphql,
    };

    if (isEditing && editingRoute) {
      postMessage({
        type: 'updateRoute',
        serverId: selectedServerId,
        routeId: editingRoute.id,
        data: routeData,
      });
    } else {
      postMessage({
        type: 'createRoute',
        serverId: selectedServerId,
        data: routeData,
      });
    }

    handleClose();
  };

  const addHeader = () => setResponseHeaders([...responseHeaders, { key: '', value: '' }]);
  const removeHeader = (index: number) =>
    setResponseHeaders(responseHeaders.filter((_, i) => i !== index));

  const addStreamChunk = () =>
    setStreamChunks([...streamChunks, { event: '', id: '', data: '', delayMs: '' }]);
  const removeStreamChunk = (index: number) =>
    setStreamChunks(streamChunks.filter((_, i) => i !== index));
  const updateStreamChunk = (
    index: number,
    patch: Partial<{ event: string; id: string; data: string; delayMs: string }>
  ) => setStreamChunks(streamChunks.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  const moveStreamChunk = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= streamChunks.length) return;
    const next = [...streamChunks];
    [next[index], next[target]] = [next[target], next[index]];
    setStreamChunks(next);
  };

  const addMatchHeader = () => setMatchHeaders([...matchHeaders, { key: '', value: '' }]);
  const removeMatchHeader = (index: number) =>
    setMatchHeaders(matchHeaders.filter((_, i) => i !== index));

  const addMatchQuery = () => setMatchQuery([...matchQuery, { key: '', value: '' }]);
  const removeMatchQuery = (index: number) =>
    setMatchQuery(matchQuery.filter((_, i) => i !== index));

  return (
    <Dialog open={showRouteModal} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent size="lg">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-brand-500/15">
              <Route className="w-5 h-5 text-brand-600 dark:text-brand-400" />
            </div>
            <div>
              <DialogTitle>{isEditing ? 'Edit Route' : 'Create New Route'}</DialogTitle>
              <DialogDescription>
                {isEditing ? 'Update route configuration' : 'Define endpoint behavior and response'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <Tabs value={activeTab} onValueChange={setActiveTab} className="px-4 sm:px-6 pt-4">
            <TabsList className="w-full grid grid-cols-4">
              {tabs.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id} className="flex items-center gap-1 sm:gap-2 text-xs sm:text-sm">
                  <tab.icon size={14} className="hidden sm:block" />
                  <tab.icon size={12} className="block sm:hidden" />
                  <span className="hidden sm:inline">{tab.label}</span>
                  <span className="sm:hidden">{tab.label.slice(0, 3)}</span>
                </TabsTrigger>
              ))}
            </TabsList>

            <div className="py-4 min-h-[280px] sm:min-h-[320px] overflow-y-auto max-h-[50vh]">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, x: 10 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -10 }}
                  transition={{ duration: 0.15 }}
                >
                  {/* Basic Tab */}
                  <TabsContent value="basic" className="space-y-5 mt-0">
                    <FormGroup>
                      <Label>Route Name</Label>
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Get Users"
                      />
                    </FormGroup>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <FormGroup>
                        <Label required>Method</Label>
                        <Select value={method} onValueChange={(v) => setMethod(v as HttpMethod)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {HTTP_METHODS.map((m) => (
                              <SelectItem key={m} value={m}>
                                <Badge variant={getMethodVariant(m)}>{m}</Badge>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FormGroup>

                      <FormGroup>
                        <Label required>Status Code</Label>
                        <Select
                          value={statusCode.toString()}
                          onValueChange={(v) => setStatusCode(parseInt(v))}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {STATUS_CODES.map((s) => (
                              <SelectItem key={s.code} value={s.code.toString()}>
                                <span className="font-mono">{s.code}</span>
                                <span className="text-surface-500 ml-2">{s.text}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FormGroup>
                    </div>

                    <FormGroup>
                      <Label required>Path</Label>
                      <Input
                        value={path}
                        onChange={(e) => setPath(e.target.value)}
                        placeholder="/api/users/:id"
                        className="font-mono"
                      />
                      <FormHint>
                        Use :param for path parameters, * for single segment, ** for catch-all
                      </FormHint>
                    </FormGroup>
                  </TabsContent>

                  {/* Response Tab */}
                  <TabsContent value="response" className="space-y-5 mt-0">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <FormGroup>
                        <Label>Response Type</Label>
                        <Select value={responseType} onValueChange={(v) => setResponseType(v as any)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="static">Static Response</SelectItem>
                            <SelectItem value="dynamic">Dynamic (Template)</SelectItem>
                            <SelectItem value="proxy">Proxy to Real Server</SelectItem>
                            <SelectItem value="stream">Stream (SSE / NDJSON / Chunked)</SelectItem>
                          </SelectContent>
                        </Select>
                      </FormGroup>

                      {responseType !== 'stream' && (
                        <FormGroup>
                          <Label>Content Type</Label>
                          <Select value={contentType} onValueChange={setContentType}>
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="application/json">application/json</SelectItem>
                              <SelectItem value="text/plain">text/plain</SelectItem>
                              <SelectItem value="text/html">text/html</SelectItem>
                              <SelectItem value="application/xml">application/xml</SelectItem>
                            </SelectContent>
                          </Select>
                        </FormGroup>
                      )}
                    </div>

                    {responseType !== 'stream' && (
                      <FormGroup>
                        <Label>Response Body</Label>
                        <Textarea
                          value={responseBody}
                          onChange={(e) => setResponseBody(e.target.value)}
                          rows={8}
                          className="font-mono text-sm"
                          placeholder='{"message": "Hello World"}'
                        />
                        <FormHint>
                          Use {'{{params.id}}'} for path params, {'{{faker.email}}'} for fake data
                        </FormHint>
                      </FormGroup>
                    )}

                    {responseType === 'stream' && (
                      <div className="space-y-5 rounded-lg border border-surface-700/60 bg-surface-800/40 p-4">
                        <div className="flex items-center gap-2">
                          <Waves size={16} className="text-brand-600 dark:text-brand-400" />
                          <Label className="mb-0">Stream Configuration</Label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <FormGroup>
                            <Label required>Stream Mode</Label>
                            <Select
                              value={streamMode}
                              onValueChange={(v) => setStreamMode(v as StreamConfig['mode'])}
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="sse">Server-Sent Events (SSE)</SelectItem>
                                <SelectItem value="ndjson">NDJSON</SelectItem>
                                <SelectItem value="chunked">Chunked (raw text)</SelectItem>
                              </SelectContent>
                            </Select>
                          </FormGroup>

                          <FormGroup>
                            <Label>Interval (ms)</Label>
                            <Input
                              type="number"
                              min={0}
                              max={60000}
                              value={streamIntervalMs}
                              onChange={(e) =>
                                setStreamIntervalMs(e.target.value === '' ? '' : parseInt(e.target.value) || 0)
                              }
                              placeholder="50"
                            />
                            <FormHint>Gap between chunks; a chunk&apos;s own delay overrides this.</FormHint>
                          </FormGroup>
                        </div>

                        {streamMode === 'sse' && (
                          <label className="flex items-center gap-2 text-xs text-surface-400">
                            <input
                              type="checkbox"
                              checked={streamEndWithDone}
                              onChange={(e) => setStreamEndWithDone(e.target.checked)}
                            />
                            End stream with <code className="font-mono">data: [DONE]</code>
                          </label>
                        )}

                        <FormGroup>
                          <Label>Content Source</Label>
                          <Select
                            value={streamSource}
                            onValueChange={(v) => setStreamSource(v as 'generator' | 'chunks')}
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="generator">Generator — synthesize an LLM API reply</SelectItem>
                              <SelectItem value="chunks">Manual Chunks — fixed list of frames</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormHint>
                            Generator and Chunks are mutually exclusive — only the selected source is saved.
                          </FormHint>
                        </FormGroup>

                        <AnimatePresence mode="wait">
                          {streamSource === 'generator' ? (
                            <motion.div
                              key="generator"
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: 'auto' }}
                              exit={{ opacity: 0, height: 0 }}
                              className="space-y-4"
                            >
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <FormGroup>
                                  <Label required>Protocol</Label>
                                  <Select
                                    value={generatorProtocol}
                                    onValueChange={(v) =>
                                      setGeneratorProtocol(v as LlmGeneratorConfig['protocol'])
                                    }
                                  >
                                    <SelectTrigger>
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="openai-chat">OpenAI Chat Completions</SelectItem>
                                      <SelectItem value="anthropic-messages">Anthropic Messages</SelectItem>
                                    </SelectContent>
                                  </Select>
                                </FormGroup>

                                <FormGroup>
                                  <Label>Model</Label>
                                  <Input
                                    value={generatorModel}
                                    onChange={(e) => setGeneratorModel(e.target.value)}
                                    placeholder="Falls back to request body / mock-model"
                                    className="font-mono"
                                  />
                                </FormGroup>
                              </div>

                              <FormGroup>
                                <Label required>Reply</Label>
                                <Textarea
                                  value={generatorReply}
                                  onChange={(e) => setGeneratorReply(e.target.value)}
                                  rows={5}
                                  className="font-mono text-sm"
                                  placeholder="You said: {{lastUserMessage}}"
                                />
                                <FormHint>
                                  Handlebars template. Use {'{{lastUserMessage}}'} for the last user message,
                                  plus the usual {'{{params}}'}, {'{{query}}'}, {'{{body}}'} context.
                                </FormHint>
                              </FormGroup>

                              <FormGroup>
                                <Label>Tokens / sec</Label>
                                <Input
                                  type="number"
                                  min={1}
                                  max={2000}
                                  value={generatorTokensPerSecond}
                                  onChange={(e) =>
                                    setGeneratorTokensPerSecond(
                                      e.target.value === '' ? '' : parseInt(e.target.value) || 1
                                    )
                                  }
                                  className="w-32"
                                  placeholder="40"
                                />
                                <FormHint>Simulated typing speed for streamed replies (default 40).</FormHint>
                              </FormGroup>
                            </motion.div>
                          ) : (
                            <motion.div
                              key="chunks"
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: 'auto' }}
                              exit={{ opacity: 0, height: 0 }}
                              className="space-y-3"
                            >
                              <div className="flex items-center justify-between">
                                <Label className="mb-0">Chunks</Label>
                                <Button type="button" variant="ghost" size="sm" onClick={addStreamChunk}>
                                  <Plus size={14} />
                                  Add Chunk
                                </Button>
                              </div>

                              {streamChunks.length === 0 ? (
                                <p className="text-xs text-surface-500 py-2">
                                  No chunks yet — add at least one frame.
                                </p>
                              ) : (
                                <div className="space-y-3">
                                  {streamChunks.map((chunk, index) => (
                                    <div
                                      key={index}
                                      className="rounded-md border border-surface-700/60 bg-surface-900/40 p-3 space-y-2"
                                    >
                                      <div className="flex items-center justify-between">
                                        <span className="text-2xs uppercase tracking-wide text-surface-500">
                                          Chunk {index + 1}
                                        </span>
                                        <div className="flex items-center gap-1">
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            disabled={index === 0}
                                            onClick={() => moveStreamChunk(index, -1)}
                                            title="Move up"
                                          >
                                            <ArrowUp size={14} />
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            disabled={index === streamChunks.length - 1}
                                            onClick={() => moveStreamChunk(index, 1)}
                                            title="Move down"
                                          >
                                            <ArrowDown size={14} />
                                          </Button>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon-sm"
                                            onClick={() => removeStreamChunk(index)}
                                            title="Remove chunk"
                                          >
                                            <Trash2 size={14} className="text-red-600 dark:text-red-400" />
                                          </Button>
                                        </div>
                                      </div>

                                      {streamMode === 'sse' && (
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                          <Input
                                            value={chunk.event}
                                            onChange={(e) =>
                                              updateStreamChunk(index, { event: e.target.value })
                                            }
                                            placeholder="event (optional)"
                                            className="text-xs font-mono"
                                          />
                                          <Input
                                            value={chunk.id}
                                            onChange={(e) => updateStreamChunk(index, { id: e.target.value })}
                                            placeholder="id (optional)"
                                            className="text-xs font-mono"
                                          />
                                        </div>
                                      )}

                                      <Textarea
                                        value={chunk.data}
                                        onChange={(e) => updateStreamChunk(index, { data: e.target.value })}
                                        rows={2}
                                        className="font-mono text-xs min-h-0"
                                        placeholder='data payload (Handlebars-templated), e.g. {"delta":"Hello"}'
                                      />

                                      <div className="flex items-center gap-2">
                                        <span className="text-xs text-surface-400 whitespace-nowrap">
                                          Delay override (ms)
                                        </span>
                                        <Input
                                          type="number"
                                          min={0}
                                          max={60000}
                                          value={chunk.delayMs}
                                          onChange={(e) =>
                                            updateStreamChunk(index, { delayMs: e.target.value })
                                          }
                                          className="w-28"
                                          placeholder="uses interval"
                                        />
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    )}

                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <Label className="mb-0">Response Headers</Label>
                        <Button type="button" variant="ghost" size="sm" onClick={addHeader}>
                          <Plus size={14} />
                          Add Header
                        </Button>
                      </div>
                      <div className="space-y-2">
                        {responseHeaders.map((header, index) => (
                          <div key={index} className="flex items-center gap-2">
                            <Input
                              value={header.key}
                              onChange={(e) => {
                                const newHeaders = [...responseHeaders];
                                newHeaders[index].key = e.target.value;
                                setResponseHeaders(newHeaders);
                              }}
                              placeholder="Header Name"
                              className="flex-1"
                            />
                            <Input
                              value={header.value}
                              onChange={(e) => {
                                const newHeaders = [...responseHeaders];
                                newHeaders[index].value = e.target.value;
                                setResponseHeaders(newHeaders);
                              }}
                              placeholder="Header Value"
                              className="flex-1"
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => removeHeader(index)}
                            >
                              <Trash2 size={14} className="text-red-600 dark:text-red-400" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </TabsContent>

                  {/* Matching Tab */}
                  <TabsContent value="matching" className="space-y-5 mt-0">
                    <p className="text-sm text-surface-400">
                      Add conditions that must match for this route to handle the request.
                    </p>

                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <Label className="mb-0">Match Request Headers</Label>
                        <Button type="button" variant="ghost" size="sm" onClick={addMatchHeader}>
                          <Plus size={14} />
                          Add
                        </Button>
                      </div>
                      {matchHeaders.length === 0 ? (
                        <p className="text-xs text-surface-500 py-2">No header conditions</p>
                      ) : (
                        <div className="space-y-2">
                          {matchHeaders.map((header, index) => (
                            <div key={index} className="flex items-center gap-2">
                              <Input
                                value={header.key}
                                onChange={(e) => {
                                  const newHeaders = [...matchHeaders];
                                  newHeaders[index].key = e.target.value;
                                  setMatchHeaders(newHeaders);
                                }}
                                placeholder="Header Name"
                                className="flex-1"
                              />
                              <Input
                                value={header.value}
                                onChange={(e) => {
                                  const newHeaders = [...matchHeaders];
                                  newHeaders[index].value = e.target.value;
                                  setMatchHeaders(newHeaders);
                                }}
                                placeholder="Expected Value"
                                className="flex-1"
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => removeMatchHeader(index)}
                              >
                                <Trash2 size={14} className="text-red-600 dark:text-red-400" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <Label className="mb-0">Match Query Parameters</Label>
                        <Button type="button" variant="ghost" size="sm" onClick={addMatchQuery}>
                          <Plus size={14} />
                          Add
                        </Button>
                      </div>
                      {matchQuery.length === 0 ? (
                        <p className="text-xs text-surface-500 py-2">No query parameter conditions</p>
                      ) : (
                        <div className="space-y-2">
                          {matchQuery.map((query, index) => (
                            <div key={index} className="flex items-center gap-2">
                              <Input
                                value={query.key}
                                onChange={(e) => {
                                  const newQuery = [...matchQuery];
                                  newQuery[index].key = e.target.value;
                                  setMatchQuery(newQuery);
                                }}
                                placeholder="Parameter Name"
                                className="flex-1"
                              />
                              <Input
                                value={query.value}
                                onChange={(e) => {
                                  const newQuery = [...matchQuery];
                                  newQuery[index].value = e.target.value;
                                  setMatchQuery(newQuery);
                                }}
                                placeholder="Expected Value"
                                className="flex-1"
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={() => removeMatchQuery(index)}
                              >
                                <Trash2 size={14} className="text-red-600 dark:text-red-400" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </TabsContent>

                  {/* Advanced Tab */}
                  <TabsContent value="advanced" className="space-y-5 mt-0">
                    <FormGroup>
                      <Label>Response Delay</Label>
                      <Select value={delayType} onValueChange={(v) => setDelayType(v as any)}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No Delay</SelectItem>
                          <SelectItem value="fixed">Fixed Delay</SelectItem>
                          <SelectItem value="random">Random Delay</SelectItem>
                        </SelectContent>
                      </Select>

                      <AnimatePresence>
                        {delayType === 'fixed' && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="mt-3"
                          >
                            <div className="flex items-center gap-2">
                              <Input
                                type="number"
                                value={delayValue}
                                onChange={(e) => setDelayValue(parseInt(e.target.value) || 0)}
                                min={0}
                                className="w-32"
                              />
                              <span className="text-sm text-surface-400">ms</span>
                            </div>
                          </motion.div>
                        )}

                        {delayType === 'random' && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="mt-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div className="flex items-center gap-2">
                                <span className="text-sm text-surface-400">Min:</span>
                                <Input
                                  type="number"
                                  value={delayMin}
                                  onChange={(e) => setDelayMin(parseInt(e.target.value) || 0)}
                                  min={0}
                                  className="flex-1"
                                />
                                <span className="text-sm text-surface-400">ms</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-sm text-surface-400">Max:</span>
                                <Input
                                  type="number"
                                  value={delayMax}
                                  onChange={(e) => setDelayMax(parseInt(e.target.value) || 0)}
                                  min={0}
                                  className="flex-1"
                                />
                                <span className="text-sm text-surface-400">ms</span>
                              </div>
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </FormGroup>

                    <FormGroup>
                      <Label>Priority</Label>
                      <Input
                        type="number"
                        value={priority}
                        onChange={(e) => setPriority(parseInt(e.target.value) || 0)}
                        className="w-32"
                      />
                      <FormHint>Higher priority routes are matched first (default: 0)</FormHint>
                    </FormGroup>

                    <FormGroup>
                      <Label>Chaos Override</Label>
                      <Select value={chaosMode} onValueChange={(v) => setChaosMode(v as typeof chaosMode)}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="inherit">Inherit server chaos</SelectItem>
                          <SelectItem value="override">Override — inject chaos on this route</SelectItem>
                          <SelectItem value="exempt">Exempt — never inject chaos here</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormHint>
                        A route override fully replaces the server&apos;s chaos setting for this route.
                      </FormHint>

                      <AnimatePresence>
                        {chaosMode === 'override' && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-sm text-surface-400 w-28">Failure rate</span>
                              <Input
                                type="number"
                                step="0.05"
                                min={0}
                                max={1}
                                value={chaosFailureRate}
                                onChange={(e) => setChaosFailureRate(parseFloat(e.target.value) || 0)}
                                className="flex-1"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm text-surface-400 w-28">Failure status</span>
                              <Input
                                type="number"
                                min={100}
                                max={599}
                                value={chaosFailureStatus}
                                onChange={(e) => setChaosFailureStatus(parseInt(e.target.value) || 503)}
                                className="flex-1"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm text-surface-400 w-28">Min delay (ms)</span>
                              <Input
                                type="number"
                                min={0}
                                value={chaosMinDelay}
                                onChange={(e) => setChaosMinDelay(parseInt(e.target.value) || 0)}
                                className="flex-1"
                              />
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm text-surface-400 w-28">Max delay (ms)</span>
                              <Input
                                type="number"
                                min={0}
                                value={chaosMaxDelay}
                                onChange={(e) => setChaosMaxDelay(parseInt(e.target.value) || 0)}
                                className="flex-1"
                              />
                            </div>
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </FormGroup>

                    {(looksGraphql || gqlEnabled) && (
                      <FormGroup>
                        <div className="flex items-center justify-between">
                          <Label className="mb-0">GraphQL Operation</Label>
                          <label className="flex items-center gap-2 text-xs text-surface-400">
                            <input
                              type="checkbox"
                              checked={gqlEnabled}
                              onChange={(e) => setGqlEnabled(e.target.checked)}
                            />
                            Match by operation
                          </label>
                        </div>
                        <FormHint>
                          Match a GraphQL POST by its operation name/type instead of the raw path.
                        </FormHint>

                        <AnimatePresence>
                          {gqlEnabled && (
                            <motion.div
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: 'auto' }}
                              exit={{ opacity: 0, height: 0 }}
                              className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4"
                            >
                              <div>
                                <span className="text-sm text-surface-400">Operation name</span>
                                <Input
                                  value={gqlOperationName}
                                  onChange={(e) => setGqlOperationName(e.target.value)}
                                  placeholder="GetUser"
                                  className="font-mono mt-1"
                                />
                              </div>
                              <div>
                                <span className="text-sm text-surface-400">Operation type</span>
                                <Select
                                  value={gqlOperationType}
                                  onValueChange={(v) =>
                                    setGqlOperationType(v as GraphQlRoute['operationType'])
                                  }
                                >
                                  <SelectTrigger className="mt-1">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="query">query</SelectItem>
                                    <SelectItem value="mutation">mutation</SelectItem>
                                    <SelectItem value="subscription">subscription</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </FormGroup>
                    )}
                  </TabsContent>
                </motion.div>
              </AnimatePresence>
            </div>
          </Tabs>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={handleClose}>
              Cancel
            </Button>
            <Button type="submit">
              {isEditing ? 'Save Changes' : 'Create Route'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
