import 'dotenv/config';
import { runAllWorkers } from './utils/reminderWorker.js';

runAllWorkers()
  .then((result) => {
    console.log('FlowTask worker completed:', JSON.stringify(result, null, 2));
    process.exit(0);
  })
  .catch((error) => {
    console.error('FlowTask worker failed:', error);
    process.exit(1);
  });
