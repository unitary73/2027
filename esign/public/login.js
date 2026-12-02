import { $, api } from './common.js';

$('#f').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  try {
    await api('POST', '/api/admin/login', { email: $('#email').value, password: $('#pw').value });
    location.href = '/admin';
  } catch (err) {
    $('#err').textContent = err.message;
  }
});
