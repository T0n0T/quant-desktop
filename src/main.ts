// 必须在 App 之前引入：日志桥要赶在应用模块图求值之前装好。
import './bootstrapLog';
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './assets/styles/variables.css';
import './assets/styles/dark.css';
import './assets/styles/settings.css';
import './assets/styles/buttons.css';
import { isEditableContextMenuTarget } from './utils/contextMenu';

// Disable default browser context menu except on editable text controls
document.addEventListener('contextmenu', (e) => {
  if (!isEditableContextMenuTarget(e.target)) {
    e.preventDefault();
  }
});

const app = createApp(App);
app.use(createPinia());
app.mount('#app');
