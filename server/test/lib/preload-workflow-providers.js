import { installWorkflowProviders } from './workflow-providers.js';

installWorkflowProviders((event) => console.log('WORKFLOW_PROVIDER ' + JSON.stringify(event)));
