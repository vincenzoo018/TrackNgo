<?php

namespace Tests\Feature;

use App\Models\AuditTrail;
use App\Models\Department;
use App\Models\Document;
use App\Models\DocumentAttachment;
use App\Models\DocumentType;
use App\Models\Role;
use App\Models\RoutingSlip;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;
use ZipArchive;

/**
 * Area OCR → "Save to document": the checked text of a page goes into the document's one digital copy (Word),
 * page by page, without downloading and uploading a Word file. Anyone involved who can open the document may save;
 * each save is in the audit trail; the copy is downloaded / printed like the document's other files (PIN).
 */
class DigitalCopyTest extends TestCase
{
    use RefreshDatabase;

    private Department $engineering;
    private Department $records;
    private User $clerk;
    private User $head;
    private User $outsider;
    private User $cart;
    private Document $document;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutVite();
        Storage::fake('local');

        $this->engineering = Department::create(['department_name' => "City Engineer's Office", 'code' => 'CEO', 'is_active' => true]);
        $this->records = Department::create(['department_name' => 'Records Office', 'code' => 'REC', 'is_active' => true]);
        $hrOffice = Department::create(['department_name' => 'Human Resource Office', 'code' => 'CHRMO', 'is_active' => true]);
        $this->clerk = $this->makeUser('Juan', 'Receiving Clerk', $this->records);
        $this->head = $this->makeUser('Ricardo', 'Department Head', $this->engineering);
        $this->outsider = $this->makeUser('Ana', 'HR', $hrOffice);
        $this->cart = $this->makeUser('Maria', 'CART', $this->records);

        $this->document = $this->makeDocument(isInternal: false);
    }

    private function makeUser(string $name, string $role, Department $department): User
    {
        return User::forceCreate([
            'first_name' => $name, 'last_name' => 'Tester', 'email' => strtolower($name) . '@example.test', 'password' => Hash::make('password'),
            'role_id' => Role::firstOrCreate(['role_name' => $role], ['position' => $role])->role_id,
            'department_id' => $department->department_id, 'is_active' => true,
        ]);
    }

    private function makeDocument(bool $isInternal): Document
    {
        static $sequence = 0;
        $sequence++;
        $type = DocumentType::firstOrCreate(['type_name' => 'Permit'], ['arta_processing_days' => 7, 'is_active' => true]);
        $document = Document::forceCreate([
            'reference_number' => sprintf('CEO-2026-%04d', $sequence), 'tracking_number' => sprintf('RS-2026-%04d', $sequence),
            'title' => 'Scanned building permit', 'submitted_by' => $isInternal ? $this->head->id : $this->clerk->id,
            'department_id' => $this->engineering->department_id, 'type_id' => $type->type_id, 'classification' => 'normal',
            'is_internal' => $isInternal, 'status' => 'Accepted', 'current_step_index' => 2, 'total_steps' => 4,
            'current_holder_id' => $this->head->id, 'current_holder_department_id' => $this->engineering->department_id,
            'attachment_path' => 'documents/scan.pdf', 'date_filed' => now(),
        ]);
        RoutingSlip::forceCreate([
            'document_id' => $document->document_id, 'tracking_number' => $document->tracking_number, 'from_user_id' => $this->clerk->id,
            'from_department_id' => $this->records->department_id, 'to_user_id' => $this->head->id,
            'target_department_id' => $this->engineering->department_id, 'sender_name' => $this->clerk->name,
            'action' => 'forward', 'status' => 'pending', 'date_received' => now(),
        ]);

        return $document;
    }

    private function save(User $user, int $page, string $text, ?Document $document = null, ?string $mode = null)
    {
        return $this->actingAs($user)->postJson(
            '/documents/' . ($document ?? $this->document)->document_id . '/digital-copy',
            ['page' => $page, 'text' => $text] + ($mode ? ['mode' => $mode] : []),
        );
    }

    private function move(User $user, int $page, string $direction)
    {
        return $this->actingAs($user)->postJson("/documents/{$this->document->document_id}/digital-copy/pages/{$page}/move", ['direction' => $direction]);
    }

    private function remove(User $user, int $page)
    {
        return $this->actingAs($user)->deleteJson("/documents/{$this->document->document_id}/digital-copy/pages/{$page}");
    }

    private function copy(): ?DocumentAttachment
    {
        return DocumentAttachment::where('document_id', $this->document->document_id)->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)->first();
    }

    /** Where each text starts in the Word file (false: not in it) */
    private function positions(string $wordText, array $needles): array
    {
        return array_map(fn ($needle) => strpos($wordText, $needle), $needles);
    }

    /** A part of the stored Word file (word/document.xml, docProps/core.xml) */
    private function wordPart(DocumentAttachment $attachment, string $part = 'word/document.xml'): string
    {
        $temp = tempnam(sys_get_temp_dir(), 'docx');
        file_put_contents($temp, Storage::disk('local')->get($attachment->file_path));
        $zip = new ZipArchive();
        $this->assertTrue($zip->open($temp) === true, 'The digital copy must be a valid Word (zip) file');
        $xml = (string) $zip->getFromName($part);
        $zip->close();
        @unlink($temp);

        return $xml;
    }

    /** The text of the stored Word file, one line per paragraph */
    private function wordText(DocumentAttachment $attachment): string
    {
        return strip_tags(str_replace('</w:p>', "\n", $this->wordPart($attachment)));
    }

    public function test_pages_scanned_one_at_a_time_become_one_word_copy_each_on_its_own_page(): void
    {
        $this->save($this->head, 3, 'Third page text.')->assertOk()->assertJson(['pages' => [3], 'outcome' => 'added']);
        $this->save($this->head, 1, 'First page & <special> text.')->assertOk()->assertJson(['pages' => [1, 3], 'outcome' => 'added']);
        $this->save($this->clerk, 2, "Second page text.\n\nIt has two paragraphs.")->assertOk()->assertJson(['pages' => [1, 2, 3], 'outcome' => 'added']);

        // Still ONE copy for the document, in page order
        $this->assertSame(1, DocumentAttachment::where('document_id', $this->document->document_id)->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)->count());
        $copy = $this->copy();
        $text = $this->wordText($copy);
        [$first, $second, $third] = $this->positions($text, ['First page &amp; &lt;special&gt; text.', 'Second page text.', 'Third page text.']);
        $this->assertTrue($first !== false && $first < $second && $second < $third, 'Pages are in page order');
        $this->assertStringContainsString('It has two paragraphs.', $text);
        $this->assertSame('CEO-2026-0001 - Digital copy.docx', $copy->file_name);

        // Each page starts on a new Word page; no "Page N" heading and no title block on the page
        $xml = $this->wordPart($copy);
        $this->assertSame(2, substr_count($xml, '<w:br w:type="page"/>'));
        $this->assertStringNotContainsString('Page 1', $text);
        $this->assertStringNotContainsString('Digital copy made in TrackNGo', $text);
        $this->assertStringStartsWith('First page', trim($text));
        // ...the title is kept in the file's properties instead
        $this->assertStringContainsString('CEO-2026-0001 — Scanned building permit (Digital copy)', $this->wordPart($copy, 'docProps/core.xml'));

        $this->assertSame(3, AuditTrail::where('document_id', $this->document->document_id)->where('action', 'Digital Copy')->count());
    }

    public function test_saving_a_page_already_in_the_copy_asks_then_adds_below_or_replaces(): void
    {
        $this->save($this->head, 1, 'Top half of page one.')->assertOk();
        $oldPath = $this->copy()->file_path;

        // Saved again without a choice: nothing changes, the person is asked
        $this->save($this->head, 1, 'Bottom half of page one.')->assertStatus(409)->assertJson(['exists' => true, 'page' => 1]);
        $this->assertSame($oldPath, $this->copy()->file_path);
        $this->assertStringNotContainsString('Bottom half', $this->wordText($this->copy()));

        // Add below: both parts, in that order, on the same page
        $this->save($this->head, 1, 'Bottom half of page one.', mode: 'append')->assertOk()->assertJson(['pages' => [1], 'outcome' => 'appended']);
        $text = $this->wordText($this->copy());
        [$top, $bottom] = $this->positions($text, ['Top half of page one.', 'Bottom half of page one.']);
        $this->assertTrue($top !== false && $top < $bottom);
        $this->assertSame(0, substr_count($this->wordPart($this->copy()), '<w:br w:type="page"/>'));
        Storage::disk('local')->assertMissing($oldPath);

        // Replace: only the new text is left
        $this->save($this->head, 1, 'Corrected page one.', mode: 'replace')->assertOk()->assertJson(['pages' => [1], 'outcome' => 'replaced', 'replaced' => true]);
        $text = $this->wordText($this->copy());
        $this->assertStringContainsString('Corrected page one.', $text);
        $this->assertStringNotContainsString('Top half', $text);

        $this->assertStringContainsString('Page 1 of the digital copy (Word) was replaced', AuditTrail::where('action', 'Digital Copy')->latest('audit_id')->value('description'));
        $this->assertSame(1, AuditTrail::where('action', 'Digital Copy')->where('description', 'like', '%added below its saved text%')->count());

        // Add below / replace on a page that is not in the copy yet simply adds it
        $this->save($this->head, 2, 'Page two.', mode: 'append')->assertOk()->assertJson(['pages' => [1, 2], 'outcome' => 'added']);
        $this->save($this->head, 0, 'No page zero')->assertUnprocessable();
        $this->save($this->head, 3, 'Bad mode', mode: 'merge')->assertUnprocessable();
    }

    public function test_pages_can_be_moved_and_removed_and_new_pages_follow_their_previous_page(): void
    {
        foreach ([1 => 'Alpha', 2 => 'Bravo', 4 => 'Delta'] as $page => $text) {
            $this->save($this->head, $page, "{$text} text.")->assertOk();
        }

        $this->move($this->head, 4, 'up')->assertOk()->assertJson(['pages' => [1, 4, 2], 'moved' => true]);
        $this->move($this->head, 1, 'up')->assertOk()->assertJson(['pages' => [1, 4, 2], 'moved' => false]);
        $this->move($this->head, 9, 'down')->assertNotFound();
        $this->move($this->head, 1, 'sideways')->assertUnprocessable();
        $this->assertSame([1, 4, 2], $this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->viewData('page')['props']['dbDocument']['digital_copy']['pages']);

        // The Word file follows the new order
        [$alpha, $delta, $bravo] = $this->positions($this->wordText($this->copy()), ['Alpha', 'Delta', 'Bravo']);
        $this->assertTrue($alpha < $delta && $delta < $bravo);

        // A new page goes right after the page with the closest lower number (3 follows 2)
        $this->save($this->head, 3, 'Charlie text.')->assertOk()->assertJson(['pages' => [1, 4, 2, 3]]);

        $this->remove($this->head, 4)->assertOk()->assertJson(['pages' => [1, 2, 3]]);
        $this->assertStringNotContainsString('Delta', $this->wordText($this->copy()));
        $this->remove($this->head, 4)->assertNotFound();

        // Removing the last page removes the digital copy (and its file)
        $this->remove($this->head, 1)->assertOk();
        $this->remove($this->head, 2)->assertOk();
        $lastPath = $this->copy()->file_path;
        $this->remove($this->head, 3)->assertOk()->assertJson(['pages' => [], 'attachment_id' => null]);
        $this->assertNull($this->copy());
        Storage::disk('local')->assertMissing($lastPath);
        $this->assertNull($this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->viewData('page')['props']['dbDocument']['digital_copy']);

        $this->assertStringContainsString('no page was left', AuditTrail::where('action', 'Digital Copy')->latest('audit_id')->value('description'));
        // "Already first" changed nothing and is not in the audit trail
        $this->assertSame(1, AuditTrail::where('action', 'Digital Copy')->where('description', 'like', '%was moved%')->count());
        $this->assertStringContainsString('Page 4 was moved up', AuditTrail::where('action', 'Digital Copy')->where('description', 'like', '%was moved%')->value('description'));
    }

    public function test_only_people_involved_may_move_or_remove_pages(): void
    {
        $this->save($this->head, 1, 'Page one.')->assertOk();
        $this->save($this->head, 2, 'Page two.')->assertOk();

        $this->move($this->outsider, 2, 'up')->assertForbidden();
        $this->move($this->cart, 2, 'up')->assertForbidden();
        $this->remove($this->outsider, 1)->assertForbidden();
        $this->remove($this->cart, 1)->assertForbidden();

        $this->assertSame([1, 2], $this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->viewData('page')['props']['dbDocument']['digital_copy']['pages']);
    }

    public function test_only_people_involved_may_save_and_empty_text_is_refused(): void
    {
        $this->save($this->outsider, 1, 'Not mine')->assertForbidden();
        $this->save($this->cart, 1, 'Monitoring only')->assertForbidden();
        // An internal document is record only for the Receiving Clerk
        $internal = $this->makeDocument(isInternal: true);
        $this->save($this->clerk, 1, 'Record only', $internal)->assertForbidden();
        $this->save($this->head, 1, '   ')->assertUnprocessable();

        $this->assertSame(0, DocumentAttachment::where('kind', DocumentAttachment::KIND_DIGITAL_COPY)->count());
    }

    public function test_the_document_page_shows_the_copy_and_it_downloads_with_the_pin(): void
    {
        $attachmentId = $this->save($this->head, 1, 'Page one.')->assertOk()->json('attachment_id');

        $page = $this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->assertOk()->viewData('page')['props'];
        $this->assertSame([1], $page['dbDocument']['digital_copy']['pages']);
        $this->assertSame($attachmentId, $page['dbDocument']['digital_copy']['attachment_id']);
        $this->assertTrue($page['dbDocument']['can_save_digital_copy']);

        $this->head->forceFill(['document_pin' => Hash::make('135790')])->save();
        $this->actingAs($this->head)->postJson("/documents/{$this->document->document_id}/export", ['attachment_id' => $attachmentId, 'pin' => '000000'])->assertForbidden();
        $this->actingAs($this->head)->postJson("/documents/{$this->document->document_id}/export", ['attachment_id' => $attachmentId, 'pin' => '135790'])->assertOk();
    }

    /** A supporting file of the document */
    private function attach(string $name, string $path): DocumentAttachment
    {
        return DocumentAttachment::create([
            'document_id' => $this->document->document_id, 'user_id' => $this->clerk->id, 'file_name' => $name,
            'file_path' => $path, 'file_size' => 10, 'file_type' => 'application/octet-stream',
        ]);
    }

    public function test_each_scanned_supporting_file_gets_its_own_copy_and_word_files_get_none(): void
    {
        $photo = $this->attach('clearance.jpg', 'attachments/clearance.jpg');
        $scan = $this->attach('budget.pdf', 'attachments/budget.pdf');
        $word = $this->attach('letter.docx', 'attachments/letter.docx');
        $saveTo = fn (DocumentAttachment $file, int $page, string $text) => $this->actingAs($this->head)->postJson(
            "/documents/{$this->document->document_id}/digital-copy", ['page' => $page, 'text' => $text, 'attachment_id' => $file->attachment_id],
        );

        $this->save($this->head, 1, 'Main page one')->assertOk();
        $saveTo($photo, 1, 'Barangay clearance of Juan')->assertOk()->assertJson(['message' => 'Page 1 was saved to the digital copy of clearance.jpg.']);
        // Page 1 of the budget is a different page 1: its own copy, no "already in the copy" question
        $saveTo($scan, 1, 'Budget page one')->assertOk();
        $saveTo($scan, 2, 'Budget page two')->assertOk();
        $saveTo($word, 1, 'Typed letter')->assertStatus(422)->assertJsonValidationErrors(['digital_copy' => 'letter.docx is a Word file, already digital: it has no digital copy.']);
        $other = $this->makeDocument(isInternal: false);
        $foreign = DocumentAttachment::create(['document_id' => $other->document_id, 'user_id' => $this->clerk->id, 'file_name' => 'x.pdf', 'file_path' => 'attachments/x.pdf', 'file_size' => 1, 'file_type' => 'application/pdf']);
        $saveTo($foreign, 1, 'Not mine')->assertStatus(422)->assertJsonValidationErrors('digital_copy');

        $copies = DocumentAttachment::where('document_id', $this->document->document_id)->where('kind', DocumentAttachment::KIND_DIGITAL_COPY)->get()->keyBy('source_attachment_id');
        $this->assertCount(3, $copies);
        $this->assertSame('clearance - Digital copy.docx', $copies[$photo->attachment_id]->file_name);
        $this->assertSame('budget - Digital copy.docx', $copies[$scan->attachment_id]->file_name);
        $this->assertSame("{$this->document->reference_number} - Digital copy.docx", $copies['']->file_name);
        $this->assertSame([false, false], $this->positions($this->wordText($copies[$scan->attachment_id]), ['Main page one', 'Barangay']));
        $this->assertNotFalse(strpos($this->wordText($copies[$scan->attachment_id]), 'Budget page two'));
        $this->assertSame(1, AuditTrail::where('description', 'like', 'Page 2 was added to the digital copy of budget.pdf (Word)%')->count());

        // Moved and removed on its own copy
        $this->actingAs($this->head)->postJson("/documents/{$this->document->document_id}/digital-copy/pages/2/move", ['direction' => 'up', 'attachment_id' => $scan->attachment_id])
            ->assertOk()->assertJson(['pages' => [2, 1]]);
        $this->actingAs($this->head)->deleteJson("/documents/{$this->document->document_id}/digital-copy/pages/1?attachment_id={$photo->attachment_id}")
            ->assertOk()->assertJson(['pages' => []]);
        $this->assertNull(DocumentAttachment::where('source_attachment_id', $photo->attachment_id)->first());

        // The page lists every copy: the main file's first
        $page = $this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->viewData('page')['props']['dbDocument'];
        $this->assertSame([null, $scan->attachment_id], array_column($page['digital_copies'], 'source_attachment_id'));
        $this->assertSame(['budget.pdf', [2, 1]], [$page['digital_copies'][1]['source_name'], $page['digital_copies'][1]['pages']]);
        $this->assertSame([1], $page['digital_copy']['pages']);
    }

    public function test_a_word_main_file_has_no_copy_and_a_corrected_supporting_file_takes_its_copy_with_it(): void
    {
        $wordDocument = $this->makeDocument(isInternal: false);
        $wordDocument->forceFill(['attachment_path' => 'documents/letter.docx'])->save();
        $this->save($this->head, 1, 'Typed', $wordDocument)->assertStatus(422)->assertJsonValidationErrors(['digital_copy' => 'A Word file is already digital: it has no digital copy.']);

        $scan = $this->attach('budget.pdf', 'attachments/budget.pdf');
        $this->actingAs($this->head)->postJson("/documents/{$this->document->document_id}/digital-copy", ['page' => 1, 'text' => 'Budget', 'attachment_id' => $scan->attachment_id])->assertOk();
        $copy = DocumentAttachment::where('source_attachment_id', $scan->attachment_id)->sole();

        // A note on the copy is about the budget
        $this->annotate($this->document, $this->head, 'Budget', $copy->attachment_id);
        $this->assertSame([$scan->attachment_id], \App\Services\Document\DocumentWorkflowService::annotatedFiles($this->document, $this->head));

        // The budget is corrected: its copy becomes an earlier version too, and saving to the old file is refused
        $scan->update(['superseded_at' => now()]);
        $this->assertNotNull($copy->refresh()->superseded_at);
        $this->assertSame([], \App\Services\Document\DocumentWorkflowService::annotatedFiles($this->document, $this->head));
        $this->actingAs($this->head)->postJson("/documents/{$this->document->document_id}/digital-copy", ['page' => 2, 'text' => 'More', 'attachment_id' => $scan->attachment_id])->assertStatus(422);
        $this->assertSame([], $this->actingAs($this->head)->get("/department-head/documents/{$this->document->document_id}")->viewData('page')['props']['dbDocument']['digital_copies']);
    }
}
