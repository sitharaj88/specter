import { Routes, Route } from 'react-router-dom';
import Layout from './components/Layout';
import Home from './pages/Home';
import GettingStarted from './pages/GettingStarted';
import AiFeatures from './pages/AiFeatures';
import Servers from './pages/Servers';
import Routes_ from './pages/Routes';
import Templates from './pages/Templates';
import Matching from './pages/Matching';
import Sequences from './pages/Sequences';
import Streaming from './pages/Streaming';
import Proxy from './pages/Proxy';
import GraphQL from './pages/GraphQL';
import WebSocket from './pages/WebSocket';
import Import from './pages/Import';
import Database from './pages/Database';
import Shortcuts from './pages/Shortcuts';
import UIOverview from './pages/UIOverview';
import Cli from './pages/Cli';
import Contracts from './pages/Contracts';
import Diagnostics from './pages/Diagnostics';
import Chaos from './pages/Chaos';
import Stateful from './pages/Stateful';
import AdminApi from './pages/AdminApi';

function App() {
  return (
    <Routes>
      <Route path="/" element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="getting-started" element={<GettingStarted />} />
        <Route path="ai" element={<AiFeatures />} />
        <Route path="servers" element={<Servers />} />
        <Route path="routes" element={<Routes_ />} />
        <Route path="templates" element={<Templates />} />
        <Route path="matching" element={<Matching />} />
        <Route path="sequences" element={<Sequences />} />
        <Route path="streaming" element={<Streaming />} />
        <Route path="chaos" element={<Chaos />} />
        <Route path="stateful" element={<Stateful />} />
        <Route path="admin-api" element={<AdminApi />} />
        <Route path="contracts" element={<Contracts />} />
        <Route path="proxy" element={<Proxy />} />
        <Route path="graphql" element={<GraphQL />} />
        <Route path="websocket" element={<WebSocket />} />
        <Route path="cli" element={<Cli />} />
        <Route path="import" element={<Import />} />
        <Route path="database" element={<Database />} />
        <Route path="diagnostics" element={<Diagnostics />} />
        <Route path="shortcuts" element={<Shortcuts />} />
        <Route path="ui-overview" element={<UIOverview />} />
      </Route>
    </Routes>
  );
}

export default App;
