import { useState, useEffect, useRef } from 'react';
import { useStore, postMessage } from '../store';
import { Server, Globe, Zap, Radio, Copy, Check } from 'lucide-react';
import type { MockServerConfig } from '../types';
import { serverBaseUrl, adminApiUrl } from '../lib/utils';
import { copyText } from '../lib/clipboard';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  Button,
  Input,
  Switch,
  FormGroup,
  Label,
  FormHint,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui';

const protocols = [
  { value: 'http', label: 'HTTP / REST', icon: Globe, description: 'RESTful API endpoints' },
  { value: 'graphql', label: 'GraphQL', icon: Zap, description: 'GraphQL queries & mutations' },
  { value: 'websocket', label: 'WebSocket', icon: Radio, description: 'Real-time connections' },
];

export function ServerModal() {
  const { editingServer, showServerModal, setShowServerModal, setEditingServer } = useStore();

  const [name, setName] = useState('');
  const [port, setPort] = useState(3000);
  const [protocol, setProtocol] = useState<'http' | 'graphql' | 'websocket'>('http');
  const [corsEnabled, setCorsEnabled] = useState(true);
  const [loggingEnabled, setLoggingEnabled] = useState(true);
  const [tlsEnabled, setTlsEnabled] = useState(false);
  const [tlsCertPath, setTlsCertPath] = useState('');
  const [tlsKeyPath, setTlsKeyPath] = useState('');
  const [adminApiEnabled, setAdminApiEnabled] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout>>();

  const isEditing = !!editingServer;
  // GraphQL/WebSocket servers don't support TLS or the admin API (0.7.0 scope: HTTP only).
  const supportsTlsAndAdmin = protocol === 'http';

  useEffect(() => {
    if (editingServer) {
      setName(editingServer.name);
      setPort(editingServer.port);
      setProtocol(editingServer.protocol);
      setCorsEnabled(editingServer.settings?.cors?.enabled ?? true);
      setLoggingEnabled(editingServer.settings?.logging?.enabled ?? true);
      setTlsEnabled(editingServer.tls?.enabled ?? false);
      setTlsCertPath(editingServer.tls?.certPath ?? '');
      setTlsKeyPath(editingServer.tls?.keyPath ?? '');
      // Absent adminApi setting means enabled.
      setAdminApiEnabled(editingServer.settings?.adminApi?.enabled ?? true);
    } else {
      setName('');
      setPort(3000);
      setProtocol('http');
      setCorsEnabled(true);
      setLoggingEnabled(true);
      setTlsEnabled(false);
      setTlsCertPath('');
      setTlsKeyPath('');
      setAdminApiEnabled(true);
    }
  }, [editingServer]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current !== undefined) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  const handleClose = () => {
    setShowServerModal(false);
    setEditingServer(null);
  };

  const handleCopyAdminUrl = async () => {
    if (await copyText(adminApiUrl({ port, tls: { enabled: tlsEnabled } }))) {
      setCopied(true);
      if (copyTimeoutRef.current !== undefined) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopied(false), 1500);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      alert('Server name is required');
      return;
    }

    if (port < 1 || port > 65535) {
      alert('Port must be between 1 and 65535');
      return;
    }

    const certPath = tlsCertPath.trim();
    const keyPath = tlsKeyPath.trim();
    if (tlsEnabled && (certPath || keyPath) && !(certPath && keyPath)) {
      alert('TLS requires both a certificate path and a key path, or neither (to auto-generate one)');
      return;
    }

    const serverData: Partial<MockServerConfig> = {
      name: name.trim(),
      port,
      protocol,
      enabled: true,
      settings: {
        cors: { enabled: corsEnabled },
        logging: { enabled: loggingEnabled, includeBody: true },
        adminApi: { enabled: adminApiEnabled },
      },
      tls: {
        enabled: tlsEnabled,
        ...(certPath && keyPath ? { certPath, keyPath } : {}),
      },
    };

    if (isEditing && editingServer) {
      postMessage({
        type: 'updateServer',
        data: { ...editingServer, ...serverData } as MockServerConfig,
      });
    } else {
      postMessage({
        type: 'createServer',
        data: serverData,
      });
    }

    handleClose();
  };

  return (
    <Dialog open={showServerModal} onOpenChange={(open) => !open && handleClose()}>
      <DialogContent size="default">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-brand-500/15">
              <Server className="w-5 h-5 text-brand-600 dark:text-brand-400" />
            </div>
            <div>
              <DialogTitle>
                {isEditing ? 'Edit Server' : 'Create New Server'}
              </DialogTitle>
              <DialogDescription>
                {isEditing ? 'Update server configuration' : 'Configure your server settings'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <div className="space-y-5 px-6 py-4 overflow-y-auto max-h-[60vh]">
            <FormGroup>
              <Label required>Server Name</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My API Server"
                autoFocus
              />
            </FormGroup>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup>
                <Label required>Port</Label>
                <Input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(parseInt(e.target.value) || 0)}
                  min={1}
                  max={65535}
                />
              </FormGroup>

              <FormGroup>
                <Label>Protocol</Label>
                <Select value={protocol} onValueChange={(v) => setProtocol(v as any)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {protocols.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        <div className="flex items-center gap-2">
                          <p.icon size={14} className="text-surface-400" />
                          {p.label}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormGroup>
            </div>

            <div className="rounded-lg bg-surface-800/50 border border-surface-700/50 p-4 space-y-4">
              <h4 className="text-sm font-medium text-surface-200">Server Settings</h4>

              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-surface-200">Enable CORS</p>
                  <p className="text-xs text-surface-500">Allow cross-origin requests</p>
                </div>
                <Switch
                  checked={corsEnabled}
                  onCheckedChange={setCorsEnabled}
                />
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-surface-200">Request Logging</p>
                  <p className="text-xs text-surface-500">Log all incoming requests</p>
                </div>
                <Switch
                  checked={loggingEnabled}
                  onCheckedChange={setLoggingEnabled}
                />
              </div>
            </div>

            {supportsTlsAndAdmin ? (
              <>
                <div className="rounded-lg bg-surface-800/50 border border-surface-700/50 p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-medium text-surface-200">HTTPS / TLS</h4>
                      <p className="text-xs text-surface-500">Serve this mock server over TLS</p>
                    </div>
                    <Switch
                      checked={tlsEnabled}
                      onCheckedChange={setTlsEnabled}
                    />
                  </div>

                  {tlsEnabled && (
                    <div className="space-y-3 pt-1">
                      <FormGroup>
                        <Label>Certificate Path</Label>
                        <Input
                          value={tlsCertPath}
                          onChange={(e) => setTlsCertPath(e.target.value)}
                          placeholder="path/to/cert.pem"
                        />
                      </FormGroup>
                      <FormGroup>
                        <Label>Key Path</Label>
                        <Input
                          value={tlsKeyPath}
                          onChange={(e) => setTlsKeyPath(e.target.value)}
                          placeholder="path/to/key.pem"
                        />
                      </FormGroup>
                      <FormHint>
                        Leave both empty to auto-generate a self-signed localhost certificate
                      </FormHint>
                    </div>
                  )}
                </div>

                <div className="rounded-lg bg-surface-800/50 border border-surface-700/50 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-sm font-medium text-surface-200">Admin &amp; Verification API</h4>
                      <p className="text-xs text-surface-500">
                        Runtime REST API for request inspection, verification &amp; scenario switching
                      </p>
                    </div>
                    <Switch
                      checked={adminApiEnabled}
                      onCheckedChange={setAdminApiEnabled}
                    />
                  </div>

                  {adminApiEnabled && (
                    <div className="flex items-center gap-1.5 rounded-md bg-surface-900/60 border border-surface-700 px-2.5 py-1.5">
                      <code className="flex-1 min-w-0 truncate text-xs font-mono text-surface-300">
                        {adminApiUrl({ port, tls: { enabled: tlsEnabled } })}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyAdminUrl}
                        title="Copy URL"
                        aria-label="Copy admin API URL"
                        className="focus-ring p-1 rounded text-surface-400 hover:text-surface-100 transition-colors duration-150 flex-shrink-0"
                      >
                        {copied ? <Check size={12} className="text-emerald-500" /> : <Copy size={12} />}
                      </button>
                    </div>
                  )}
                  <FormHint>
                    Inspect requests, verify call counts, toggle routes and override chaos over plain HTTP
                  </FormHint>
                </div>
              </>
            ) : (
              <p className="text-xs text-surface-500">
                HTTPS/TLS and the Admin API are available for HTTP servers only.
              </p>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={handleClose}>
              Cancel
            </Button>
            <Button type="submit">
              {isEditing ? 'Save Changes' : 'Create Server'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
