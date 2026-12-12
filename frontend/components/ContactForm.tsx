import React, { useState } from 'react';

export default function ContactForm() {
  const [success, setSuccess] = useState(false);

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSuccess(false);
    const form = e.currentTarget;
    const fd = new FormData(form);
    const data = {
      name: String(fd.get('name') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      phone: String(fd.get('phone') || '').trim(),
      subject: String(fd.get('subject') || '').trim(),
      message: String(fd.get('message') || '').trim(),
    };

    try {
      const messages = JSON.parse(localStorage.getItem('contact_messages') || '[]');
      messages.push({ ...data, timestamp: new Date().toISOString() });
      localStorage.setItem('contact_messages', JSON.stringify(messages));
      setSuccess(true);
      form.reset();
    } catch (error) {
      console.error('Error submitting contact form:', error);
    }
  };

  return (
    <form className="bg-white rounded-2xl shadow p-8 flex flex-col gap-4 w-full max-w-lg" onSubmit={onSubmit} aria-label="Contact form">
      <div className="flex gap-4">
        <div className="flex-1">
          <label className="block text-primary-900 font-semibold mb-1">Name*</label>
          <input name="name" required minLength={2} className="w-full px-3 py-2 rounded bg-neutral-200 focus:outline-none" />
        </div>
        <div className="flex-1">
          <label className="block text-primary-900 font-semibold mb-1">Phone</label>
          <input name="phone" className="w-full px-3 py-2 rounded bg-neutral-200 focus:outline-none" />
        </div>
      </div>
      <label className="block text-primary-900 font-semibold mb-1">Email*</label>
      <input name="email" type="email" required className="w-full px-3 py-2 rounded bg-neutral-200 focus:outline-none" />
      <label className="block text-primary-900 font-semibold mb-1">Subject</label>
      <input name="subject" className="w-full px-3 py-2 rounded bg-neutral-200 focus:outline-none" />
      <label className="block text-primary-900 font-semibold mb-1">Message*</label>
      <textarea name="message" required minLength={5} rows={4} className="w-full px-3 py-2 rounded bg-neutral-200 focus:outline-none" />
      <button type="submit" className="mt-2 bg-primary-700 text-white px-6 py-2 rounded-full font-semibold hover:bg-primary-900 transition-colors focus:outline focus:ring-2 focus:ring-primary-700">
        Send Message
      </button>
      {success && <div className="text-green-700 font-semibold mt-2">Thank you! Your message has been sent.</div>}
    </form>
  );
}
